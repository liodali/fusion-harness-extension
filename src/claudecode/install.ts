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
	{ name: "fusion-config", description: "Configure a Fusion role's model and effort ([executor|scout] haiku | sonnet | opus | fable; scout also executor | supervisor)", body: "The arguments are: {{args}}. Call the fusion_configure tool with role (executor or scout; executor when not named) model, and effort when one is named. With no arguments, first call fusion_doctor to show the current models, then ask the user which role and tier to select. Relay the tool's output verbatim." },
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

/** Register the sidecar at Claude Code's USER scope through the documented
 * CLI (`claude mcp add -s user fusion -- bun <entry>`): every Claude Code
 * surface on the machine - the CLI, the Desktop app's local Cowork
 * sessions, the IDE extensions - then exposes the fusion tools, and the
 * sidecar resolves its workspace from the session's own working directory
 * (no FUSION_WORKSPACE pin at this scope). Agents and commands stay
 * per-project by design: the model choice belongs to the project. */
export async function registerUserScope(moduleUrl = import.meta.url, exec: (command: string, args: string[]) => Promise<{ stdout: string; stderr: string }> = defaultExec): Promise<string> {
	const entry = sidecarEntry(moduleUrl);
	const { stderr } = await exec("claude", ["mcp", "add", "-s", "user", "fusion", "--", "bun", entry]);
	if (stderr.trim()) throw new Error(stderr.trim());
	return entry;
}

async function defaultExec(command: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
	const { execFile } = await import("node:child_process");
	const { promisify } = await import("node:util");
	return promisify(execFile)(command, args);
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
	const userScope = process.argv.slice(2).includes("--user");
	const positional = process.argv.slice(2).filter((argument) => argument !== "--user");
	const [workspace, model] = positional;
	if (!workspace && !userScope) {
		console.error("Usage: bun src/claudecode/install.ts <workspace> [model] [--user]");
		console.error("Writes .mcp.json, .claude/agents, and .claude/commands for the Fusion sidecar into the workspace.");
		console.error("--user (optionally without a workspace) additionally registers the sidecar at Claude Code's user scope,");
		console.error("so every Claude Code surface on this machine - CLI, the Desktop app's local Cowork sessions, IDE");
		console.error("extensions - exposes the fusion tools; the sidecar then resolves its workspace per session.");
		process.exitCode = 2;
	} else {
		try {
			if (userScope) {
				const entry = await registerUserScope();
				console.log(`Fusion sidecar registered at Claude Code user scope: claude mcp add -s user fusion -- bun ${entry}`);
				console.log("Every Claude Code surface on this machine now exposes the fusion tools; agents and commands stay per-project.");
				console.log("To undo: claude mcp remove -s user fusion");
			}
			if (workspace) {
				const result = await installClaudeWorkspace(workspace, model);
				console.log(`Fusion sidecar installed into ${workspace}.`);
				console.log(`- MCP server entry: ${result.mcpConfig} (bun ${result.entry})`);
				console.log(`- Agents: ${result.agents.executor}, ${result.agents.scout}`);
				console.log(`- Commands: ${result.commands.join(", ")}`);
				console.log("Restart your Claude Code session in the workspace, approve the project MCP server when prompted, and /fusion-run starts a run.");
			}
		} catch (error) {
			console.error(error instanceof Error ? error.message : String(error));
			process.exitCode = 1;
		}
	}
}
