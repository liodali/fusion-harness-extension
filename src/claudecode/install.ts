/** The Claude Code install step: Fusion's entire surface on this host is
 * workspace-local files Claude Code natively discovers — a project MCP
 * server entry (.mcp.json), the two agent definitions (.claude/agents), and
 * the slash commands (.claude/commands). Everything is generated from the
 * same source of truth the sidecar uses, so there is no committed copy to
 * drift, and the installer is idempotent: an existing .mcp.json keeps its
 * other servers untouched and the fusion entry is replaced in place.
 *
 * Claude Code asks the operator to approve a project-scoped MCP server on
 * first use (by design); the installer says so rather than implying the
 * server is silently active. */

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeClaudeAgents, validateClaudeModel } from "./service.ts";

export const FUSION_COMMANDS: readonly { name: string; description: string; body: string }[] = [
	{ name: "fusion-run", description: "Start a Fusion run with the given task", body: "Call the fusion_start tool with {{args}} as the task, verbatim, then follow the supervisor protocol it returns for the rest of the session." },
	{ name: "fusion-status", description: "Show the Fusion run status and guided recovery", body: "Call the fusion_status tool and relay its output verbatim. It is JSON: summarize the phase and pending work for the user, and follow nextAction exactly." },
	{ name: "fusion-doctor", description: "Diagnose the Fusion sidecar (read-only)", body: "Call the fusion_doctor tool and relay its output verbatim, then address each reported problem before using Fusion again." },
	{ name: "fusion-config", description: "Configure the Fusion executor and scout model (haiku | sonnet | opus | claude-<id>)", body: "Call the fusion_configure tool with model {{args}}. With no arguments, first call fusion_doctor to show the current model, then ask the user which tier to select. Relay the tool's output verbatim." },
	{ name: "fusion-resume", description: "Report the retained run and reissue an outstanding delegation", body: "Call the fusion_resume tool and follow its output: when a delegation is retained, reissue exactly the delegation text it shows to the fusion-executor subagent with the SAME request identity — never as new work." },
	{ name: "fusion-stop", description: "Stop the outstanding Fusion delegation or scout", body: "Call the fusion_stop tool with reason {{args}} and relay its output verbatim." },
	{ name: "fusion-clean", description: "Finish the run and release workspace ownership", body: "Call the fusion_reset tool and relay its output verbatim. If it refuses, follow the guided recovery in the refusal exactly." },
];

/** The absolute path of the sidecar entry inside this Fusion checkout, for
 * the .mcp.json launcher entry. */
export function sidecarEntry(moduleUrl: string): string {
	let path: string;
	if (moduleUrl.startsWith("file:")) path = fileURLToPath(moduleUrl);
	else path = resolve(moduleUrl);
	return join(dirname(path), "main.ts");
}

export interface InstallResult {
	mcpConfig: string;
	agents: { executor: string; scout: string };
	commands: string[];
	entry: string;
}

export async function installClaudeWorkspace(workspace: string, modelInput = "sonnet", moduleUrl = import.meta.url): Promise<InstallResult> {
	const model = validateClaudeModel(modelInput);
	const entry = sidecarEntry(moduleUrl);
	const mcpPath = join(workspace, ".mcp.json");
	let config: Record<string, unknown> = {};
	try {
		const existing: unknown = JSON.parse(await readFile(mcpPath, "utf8"));
		if (typeof existing === "object" && existing !== null && !Array.isArray(existing)) config = existing as Record<string, unknown>;
	} catch { /* a missing or unreadable .mcp.json starts fresh; other servers are never touched. */ }
	const servers = { ...((config.mcpServers as Record<string, unknown> | undefined) ?? {}) };
	servers.fusion = { type: "stdio", command: "bun", args: [entry], env: { FUSION_WORKSPACE: workspace } };
	await writeFile(mcpPath, `${JSON.stringify({ ...config, mcpServers: servers }, null, 2)}\n`);

	const agents = await writeClaudeAgents(workspace, model);

	const commandsDirectory = join(workspace, ".claude", "commands");
	await mkdir(commandsDirectory, { recursive: true });
	const commands: string[] = [];
	for (const command of FUSION_COMMANDS) {
		const path = join(commandsDirectory, `${command.name}.md`);
		await writeFile(path, `---\ndescription: ${command.description}\n---\n\n${command.body}\n`);
		commands.push(path);
	}
	return { mcpConfig: mcpPath, agents, commands, entry };
}

if (import.meta.main) {
	const [workspace, model] = process.argv.slice(2);
	if (!workspace) {
		console.error("Usage: bun src/claudecode/install.ts <workspace> [model]");
		console.error("Writes .mcp.json, .claude/agents, and .claude/commands for the Fusion sidecar into the workspace.");
		process.exitCode = 2;
	} else {
		try {
			const result = await installClaudeWorkspace(workspace, model);
			console.log(`Fusion sidecar installed into ${workspace}.`);
			console.log(`- MCP server entry: ${result.mcpConfig} (bun ${result.entry})`);
			console.log(`- Agents: ${result.agents.executor}, ${result.agents.scout}`);
			console.log(`- Commands: ${result.commands.join(", ")}`);
			console.log("Restart your Claude Code session in the workspace, approve the project MCP server when prompted, and /fusion-run starts a run.");
		} catch (error) {
			console.error(error instanceof Error ? error.message : String(error));
			process.exitCode = 1;
		}
	}
}
