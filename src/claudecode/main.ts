/** The Fusion sidecar entry for Claude Code: `bun src/claudecode/main.ts`,
 * launched by the plugin's MCP server definition with the project
 * directory as the working directory. stdout is the MCP protocol channel;
 * every diagnostic goes to stderr. */
import { createClaudeSidecar } from "./service.ts";
import { createMcpServer, runMcpStdio } from "../mcp/protocol.ts";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const version: string = require("../../package.json").version;

async function main(): Promise<void> {
	const log = (message: string) => { console.error(`[fusion] ${message}`); };
	const sidecar = await createClaudeSidecar(version, { workspace: process.env.FUSION_WORKSPACE ?? process.cwd() });
	const server = createMcpServer({ name: "fusion-claudecode", version, tools: sidecar.tools, call: sidecar.call, log });
	log(`fusion-claudecode ${version} serving workspace ${sidecarFileWorkspace(sidecar)} on stdio`);
	try {
		await runMcpStdio(server, process.stdin, process.stdout, log);
	} finally {
		await sidecar.close();
	}
}

function sidecarFileWorkspace(sidecar: { workspace: string }): string {
	return sidecar.workspace;
}

await main();
