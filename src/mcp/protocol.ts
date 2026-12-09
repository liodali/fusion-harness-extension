/** A minimal, dependency-free MCP stdio server: JSON-RPC 2.0 messages over
 * newline-delimited stdio. Only the surface a Fusion host needs is
 * implemented — initialize, tools/list, tools/call, ping — with runtime
 * validation on every inbound message, the same discipline the OpenCode
 * host contract uses: no unvalidated field is ever trusted.
 *
 * Tool errors are reported as normal tool results (`isError: true`) rather
 * than JSON-RPC errors, so the supervisor model SEES Fusion's refusal and
 * guided-recovery text — a protocol-level error would hide it. */

export const MCP_PROTOCOL_VERSION = "2025-06-18";

export interface McpToolDefinition {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
}

export interface McpToolResult {
	content: { type: "text"; text: string }[];
	isError?: boolean;
}

export interface McpServerOptions {
	name: string;
	version: string;
	tools: readonly McpToolDefinition[];
	/** Runtime-validated dispatch; thrown errors become isError results. */
	call: (name: string, input: Record<string, unknown>) => Promise<McpToolResult> | McpToolResult;
	/** Diagnostics go to stderr only: stdout is the protocol channel. */
	log?: (message: string) => void;
}

const jsonRpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", ...(id === undefined ? {} : { id }), error: { code, message } });

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The pure request handler: unit-testable without any stream. Returns the
 * response object, or undefined for notifications and messages that must
 * not produce a response (per JSON-RPC, a request without an id is a
 * notification and is never answered, even on failure). */
export function createMcpServer(options: McpServerOptions) {
	const toolNames = new Set(options.tools.map((tool) => tool.name));
	let initialized = false;
	return {
		get initialized() { return initialized; },
		async handle(message: unknown): Promise<Record<string, unknown> | undefined> {
			if (!isObject(message) || typeof message.jsonrpc !== "string" || message.jsonrpc !== "2.0") return undefined;
			const id = message.id;
			const method = message.method;
			if (typeof method !== "string") return id === undefined ? undefined : jsonRpcError(id, -32600, "Invalid JSON-RPC message: a method is required.");
			if (id === undefined) {
				// A notification: never answered, but it can advance state.
				if (method === "notifications/initialized") initialized = true;
				return undefined;
			}
			if (method === "initialize") {
				const params = isObject(message.params) ? message.params : {};
				const requested = typeof params.protocolVersion === "string" && params.protocolVersion.trim() ? params.protocolVersion.trim() : MCP_PROTOCOL_VERSION;
				initialized = true;
				return { jsonrpc: "2.0", id, result: { protocolVersion: requested, capabilities: { tools: { listChanged: false } }, serverInfo: { name: options.name, version: options.version } } };
			}
			if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
			if (method === "tools/list") {
				return { jsonrpc: "2.0", id, result: { tools: options.tools.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })) } };
			}
			if (method === "tools/call") {
				const params = isObject(message.params) ? message.params : {};
				const name = params.name;
				if (typeof name !== "string" || !toolNames.has(name)) {
					return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `Unknown Fusion tool: ${typeof name === "string" ? name : "(missing)"}. The Fusion sidecar exposes: ${[...toolNames].join(", ")}.` }], isError: true } };
				}
				const input = isObject(params.arguments) ? params.arguments : {};
				try {
					const result = await options.call(name, input);
					if (!isObject(result) || !Array.isArray(result.content) || !result.content.every((item) => isObject(item) && item.type === "text" && typeof item.text === "string")) throw new Error("Fusion tool returned an invalid result envelope.");
					return { jsonrpc: "2.0", id, result: { content: result.content, ...(result.isError === true ? { isError: true } : {}) } };
				} catch (error) {
					return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true } };
				}
			}
			return jsonRpcError(id, -32601, `MCP method not supported by the Fusion sidecar: ${method}.`);
		},
	};
}

/** The stdio loop: newline-delimited JSON-RPC over the given streams.
 * Inbound lines that do not parse are logged and skipped — a malformed line
 * must never kill the server or block the stream. */
export async function runMcpStdio(server: ReturnType<typeof createMcpServer>, input: NodeJS.ReadableStream, output: NodeJS.WritableStream, log: (message: string) => void = () => {}): Promise<void> {
	const { createInterface } = await import("node:readline");
	const lines = createInterface({ input });
	let closed = false;
	const write = (payload: Record<string, unknown>) => {
		if (closed) return;
		output.write(`${JSON.stringify(payload)}\n`);
	};
	const pending: Promise<void>[] = [];
	for await (const line of lines) {
		const text = line.trim();
		if (!text) continue;
		let message: unknown;
		try { message = JSON.parse(text); } catch (error) { log(`skipping a malformed MCP line: ${error instanceof Error ? error.message : String(error)}`); continue; }
		pending.push(server.handle(message).then((response) => { if (response !== undefined) write(response); }).catch((error) => { log(`MCP handler failure: ${error instanceof Error ? error.message : String(error)}`); }));
	}
	await Promise.all(pending);
	closed = true;
}
