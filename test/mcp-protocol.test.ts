import { describe, expect, test } from "bun:test";
import { createMcpServer, MCP_PROTOCOL_VERSION, type McpToolDefinition } from "../src/mcp/protocol.ts";

const tools: McpToolDefinition[] = [
	{ name: "fusion_status", description: "Status.", inputSchema: { type: "object", properties: {} } },
	{ name: "fusion_fail", description: "Always throws.", inputSchema: { type: "object", properties: {} } },
];

function server() {
	return createMcpServer({ name: "fusion-test", version: "0.0.0-test", tools, call: (name) => {
		if (name === "fusion_fail") throw new Error("deliberate failure");
		return { content: [{ type: "text", text: "ok" }] };
	} });
}

describe("MCP protocol", () => {
	test("initialize answers with the negotiated protocol version and server info", async () => {
		const response = await server().handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
		expect(response).toMatchObject({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18", serverInfo: { name: "fusion-test", version: "0.0.0-test" } } });
	});

	test("initialize without a client version falls back to the supported one", async () => {
		const response = await server().handle({ jsonrpc: "2.0", id: 2, method: "initialize" });
		expect((response?.result as { protocolVersion: string }).protocolVersion).toBe(MCP_PROTOCOL_VERSION);
	});

	test("notifications are never answered and advance initialization", async () => {
		const instance = server();
		expect(await instance.handle({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeUndefined();
		expect(instance.initialized).toBe(true);
	});

	test("tools/list returns the definitions verbatim", async () => {
		const response = await server().handle({ jsonrpc: "2.0", id: 3, method: "tools/list" });
		expect((response?.result as { tools: McpToolDefinition[] }).tools).toHaveLength(2);
		expect((response?.result as { tools: McpToolDefinition[] }).tools[0]).toMatchObject({ name: "fusion_status", description: "Status." });
	});

	test("tools/call dispatches and returns the tool result", async () => {
		const response = await server().handle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "fusion_status", arguments: {} } });
		expect(response).toMatchObject({ jsonrpc: "2.0", id: 4, result: { content: [{ type: "text", text: "ok" }] } });
	});

	test("a thrown tool error becomes an isError result the model can read, not a protocol error", async () => {
		const response = await server().handle({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "fusion_fail", arguments: {} } });
		expect(response).toMatchObject({ jsonrpc: "2.0", id: 5, result: { content: [{ type: "text", text: "deliberate failure" }], isError: true } });
		expect((response as { error?: unknown }).error).toBeUndefined();
	});

	test("an unknown tool is an isError result naming the exposed tools", async () => {
		const response = await server().handle({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "fusion_missing", arguments: {} } });
		const result = response?.result as { content: { text: string }[]; isError: boolean };
		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain("Unknown Fusion tool: fusion_missing");
		expect(result.content[0].text).toContain("fusion_status");
	});

	test("an invalid result envelope is reported as an isError result, never leaked", async () => {
		const instance = createMcpServer({ name: "fusion-test", version: "0.0.0-test", tools, call: () => ({ content: [{ type: "text", text: 42 }] } as never) });
		const response = await instance.handle({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "fusion_status", arguments: {} } });
		expect((response?.result as { isError: boolean }).isError).toBe(true);
	});

	test("unsupported methods get a JSON-RPC error; ping does not", async () => {
		expect(await server().handle({ jsonrpc: "2.0", id: 8, method: "ping" })).toMatchObject({ jsonrpc: "2.0", id: 8, result: {} });
		const response = await server().handle({ jsonrpc: "2.0", id: 9, method: "resources/list" });
		expect(response).toMatchObject({ jsonrpc: "2.0", id: 9, error: { code: -32601 } });
	});

	test("non-objects and non-2.0 envelopes are ignored", async () => {
		expect(await server().handle("nope")).toBeUndefined();
		expect(await server().handle({ jsonrpc: "1.0", id: 10, method: "ping" })).toBeUndefined();
	});
});
