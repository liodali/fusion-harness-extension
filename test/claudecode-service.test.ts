import { afterAll, describe, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClaudeSidecar, validateClaudeModel, writeClaudeAgents, CLAUDE_CAPABILITIES } from "../src/claudecode/service.ts";
import { openWorkspaceRegistry } from "../src/workspace/ownership.ts";
import { readRunManifest } from "../src/core/manifest.ts";

const run = promisify(execFile);

const roots: string[] = [];
afterAll(async () => { await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))); });

async function tempWorkspace(): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "fusion-claude-"));
	roots.push(root);
	const workspace = join(root, "ws");
	await mkdir(workspace);
	await run("git", ["init"], { cwd: workspace }).catch(() => {});
	await run("git", ["config", "user.email", "test@fusion"], { cwd: workspace }).catch(() => {});
	await run("git", ["config", "user.name", "fusion test"], { cwd: workspace }).catch(() => {});
	await writeFile(join(workspace, "seed.txt"), "seed\n");
	await run("git", ["add", "."], { cwd: workspace }).catch(() => {});
	await run("git", ["commit", "-m", "seed"], { cwd: workspace }).catch(() => {});
	return workspace;
}

async function sidecarRoots(): Promise<{ registryRoot: string; stateRoot: string }> {
	const root = await mkdtemp(join(tmpdir(), "fusion-claude-state-"));
	roots.push(root);
	return { registryRoot: join(root, "ownership"), stateRoot: join(root, "state") };
}

async function sidecarFor(workspace: string, roots?: { registryRoot: string; stateRoot: string }) {
	const own = roots ?? await sidecarRoots();
	return { ...own, sidecar: await createClaudeSidecar("0.0.0-test", { workspace, ownershipRoot: own.registryRoot, stateRoot: own.stateRoot, canonicalize: async (path: string) => path }) };
}

async function call(sidecar: Awaited<ReturnType<typeof sidecarFor>>["sidecar"], name: string, input: Record<string, unknown> = {}): Promise<string> {
	const result = await sidecar.call(name, input);
	return result.content[0].text;
}

async function callError(sidecar: Awaited<ReturnType<typeof sidecarFor>>["sidecar"], name: string, input: Record<string, unknown> = {}): Promise<string> {
	try {
		const result = await sidecar.call(name, input);
		return `unexpectedly succeeded: ${result.content[0].text.slice(0, 80)}`;
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
}

const report = (path: string) => `I made the change.\n\`\`\`json\n{"status":"done","summary":"edited","files_changed":[{"path":"${path}","change":"edit"}],"checks":[{"command":"echo ok","result":"pass"}],"blockers":[]}\n\`\`\`\nDone.`;

describe("Claude Code sidecar", () => {
	test("the full delegation protocol runs start to release with honest evidence", async () => {
		const workspace = await tempWorkspace();
		const { registryRoot, sidecar } = await sidecarFor(workspace);
		try {
			const started = await call(sidecar, "fusion_start", { task: "edit the seed file" });
			expect(started).toContain("Fusion run");
			expect(started).toContain("Supervisor protocol to follow for this run:");
			const registry = await openWorkspaceRegistry(registryRoot);
			const owned = await registry.inspect(workspace);
			expect(owned?.manifest.owner.harness).toBe("claude");

			const status = JSON.parse(await call(sidecar, "fusion_status"));
			expect(status.workspaceClaimed).toBe(true);
			expect(status.capabilities).toEqual(CLAUDE_CAPABILITIES);
			const runId: string = status.runId;

			const delegation = await call(sidecar, "fusion_delegate", { action: "execute", title: "edit", brief: "Change seed.txt to say hello." });
			expect(delegation).toContain("Fusion delegation recorded (request Fusion execute");
			expect(delegation).toContain("----- delegation text -----");
			const retained = await registry.inspect(workspace);
			expect(retained?.manifest.pending?.action).toBe("execute");
			expect(retained?.manifest.recovery).toBe("pending");

			const refused = await callError(sidecar, "fusion_delegate", { action: "revise", title: "x", brief: "y" });
			expect(refused).toContain("is already outstanding");

			await writeFile(join(workspace, "seed.txt"), "hello\n");
			const settled = await call(sidecar, "fusion_reconcile", { result: report("seed.txt") });
			expect(settled).toContain("Fusion delegation settled as completed");
			expect(settled).toContain("matched the workspace diff");
			const settledRecord = await registry.inspect(workspace);
			expect(settledRecord?.manifest.recovery).toBe("settled");
			expect(settledRecord?.manifest.lastResult?.evidence?.some((ref) => ref.includes("seed.txt"))).toBe(true);

			const after = JSON.parse(await call(sidecar, "fusion_status"));
			expect(after.executed).toBe(true);
			expect(after.phase).toBe("reviewing");
			expect(after.awaiting).toBeUndefined();

			const again = await callError(sidecar, "fusion_start", { task: "another" });
			expect(again).toContain("Finish and reset the existing Fusion run before starting another");

			const reset = await call(sidecar, "fusion_reset");
			expect(reset).toContain("Released settled Fusion ownership");
			expect(await registry.inspect(workspace)).toBeUndefined();
			const archived = await registry.archived(runId);
			expect(archived?.recovery).toBe("settled");
			expect(archived?.owner.harness).toBe("claude");
		} finally {
			await sidecar.close();
		}
	});

	test("a foreign owner's start refusal carries the guided recovery, not a dead end", async () => {
		const workspace = await tempWorkspace();
		const roots = await sidecarRoots();
		const registry = await openWorkspaceRegistry(roots.registryRoot);
		const foreign = readRunManifest({ version: 2, runId: "run-foreign", owner: { harness: "opencode", supervisorId: "ses_old", workspace },
			state: { runActive: true, executed: false, delegating: false, finalFixUsed: false, resumePending: false, revisions: 0, scoutCalls: 0, settleNudges: 0, phase: "executing" },
			capabilities: { transcriptReopen: true, activeTurnReattach: false, durableExecution: false, idempotentSubmission: false, readOnlyScout: true, exactScoutToolLimit: true, workerAbort: true, workerEvents: true },
			recovery: "pending", pending: { action: "execute", requestId: "Fusion execute req-foreign" } }, { harness: "opencode", workspace });
		(await registry.claim(foreign)).close();
		const { sidecar } = await sidecarFor(workspace, roots);
		try {
			const refusal = await callError(sidecar, "fusion_start", { task: "work" });
			expect(refusal).toContain("Another Fusion run owns this workspace (run run-foreign, owner opencode:ses_old, pending execute)");
			expect(refusal).toContain("--confirm-stopped");
			expect(refusal).toContain("fusion_status and fusion_doctor show the full guided recovery");

			const status = JSON.parse(await call(sidecar, "fusion_status"));
			expect(status.owner.harness).toBe("opencode");
			expect(status.nextAction).toContain("reopening or resuming that session first if it is closed");
			const doctor = await call(sidecar, "fusion_doctor");
			expect(doctor).toContain("claude");
			expect(doctor).toContain("another session owns this workspace");
		} finally {
			await sidecar.close();
		}
	});

	test("a foreign record discovered at claim time carries the same guided recovery", async () => {
		const workspace = await tempWorkspace();
		const { registryRoot, sidecar } = await sidecarFor(workspace);
		try {
			const registry = await openWorkspaceRegistry(registryRoot);
			const foreign = readRunManifest({ version: 2, runId: "run-late", owner: { harness: "pi", supervisorId: "pi-sup", workspace },
				state: { runActive: true, executed: false, delegating: false, finalFixUsed: false, resumePending: false, revisions: 0, scoutCalls: 0, settleNudges: 0, phase: "executing" },
				capabilities: { transcriptReopen: false, activeTurnReattach: false, durableExecution: true, idempotentSubmission: false, readOnlyScout: false, exactScoutToolLimit: false, workerAbort: false, workerEvents: false },
				recovery: "pending", pending: { action: "execute", requestId: "Fusion execute req-late" } }, { harness: "pi", workspace });
			(await registry.claim(foreign)).close();
			// The sidecar was created before the record existed, so the refusal
			// comes from the claim path itself — the v0.1.9 discipline.
			const refusal = await callError(sidecar, "fusion_start", { task: "work" });
			expect(refusal).toContain("Another Fusion run owns this workspace (run run-late, owner pi:pi-sup)");
			expect(refusal).toContain("--confirm-stopped");
			expect(refusal).toContain("fusion_status and fusion_doctor show the full guided recovery");
		} finally {
			await sidecar.close();
		}
	});

	test("a restarted sidecar reattaches the retained run and reissues the same request", async () => {
		const workspace = await tempWorkspace();
		const { registryRoot, stateRoot } = await sidecarFor(workspace);
		const first = await createClaudeSidecar("0.0.0-test", { workspace, ownershipRoot: registryRoot, stateRoot, canonicalize: async (path: string) => path });
		await call(first, "fusion_start", { task: "edit the seed file" });
		const delegation = await call(first, "fusion_delegate", { action: "execute", title: "edit", brief: "Change seed.txt." });
		const requestId = delegation.match(/request (Fusion execute [^)]+)\)/)?.[1];
		expect(requestId).toBeTruthy();
		await first.close();

		const second = await createClaudeSidecar("0.0.0-test", { workspace, ownershipRoot: registryRoot, stateRoot, canonicalize: async (path: string) => path });
		try {
			const status = JSON.parse(await call(second, "fusion_status"));
			expect(status.pending.requestId).toBe(requestId);
			expect(status.workspaceClaimed).toBe(true);

			const resume = await call(second, "fusion_resume");
			expect(resume).toContain(requestId!);
			expect(resume).toContain("SAME request identity");
			expect(resume).toContain("never as new work");

			await writeFile(join(workspace, "seed.txt"), "changed\n");
			const settled = await call(second, "fusion_reconcile", { result: report("seed.txt") });
			expect(settled).toContain("settled as completed");
			expect(await call(second, "fusion_reset")).toContain("Released settled Fusion ownership");
		} finally {
			await second.close();
		}
	});

	test("fusion_amend records the user's addition on the run and frees the next revise", async () => {
		const workspace = await tempWorkspace();
		const { sidecar } = await sidecarFor(workspace);
		try {
			await expect(call(sidecar, "fusion_amend", { text: "also x" })).rejects.toThrow();
			await call(sidecar, "fusion_start", { task: "edit the seed file" });
			expect(await call(sidecar, "fusion_amend", { text: "keep the header" })).toContain("Include it in the brief");
			await call(sidecar, "fusion_delegate", { action: "execute", title: "edit", brief: "Change seed.txt." });
			expect(await call(sidecar, "fusion_amend", { text: "and the footer" })).toContain("does not count toward the revision limit");
			const status = JSON.parse(await call(sidecar, "fusion_status"));
			expect(status.originalTask).toContain("Amendment from the user during the run: keep the header");
			expect(status.originalTask).toContain("Amendment from the user during the run: and the footer");
			expect(status.amendmentPending).toBe(true);
		} finally {
			await sidecar.close();
		}
	});

	test("stop settles the outstanding request as cancelled; configure validates and writes the agent files", async () => {
		const workspace = await tempWorkspace();
		const { sidecar } = await sidecarFor(workspace);
		try {
			await call(sidecar, "fusion_start", { task: "edit the seed file" });
			await call(sidecar, "fusion_delegate", { action: "execute", title: "edit", brief: "Change seed.txt." });
			const stopped = await call(sidecar, "fusion_stop", { reason: "wrong brief" });
			expect(stopped).toContain("settled as cancelled");
			const status = JSON.parse(await call(sidecar, "fusion_status"));
			expect(status.pending).toBeUndefined();
			expect(await call(sidecar, "fusion_reset")).toContain("Released settled Fusion ownership");

			expect(() => validateClaudeModel("gpt-5")).toThrow("not a Claude Code subagent model");
			expect(validateClaudeModel("haiku")).toEqual({ provider: "anthropic", modelId: "haiku" });
			expect(validateClaudeModel("claude-opus-5-5")).toEqual({ provider: "anthropic", modelId: "claude-opus-5-5" });

			const configured = await call(sidecar, "fusion_configure", { model: "sonnet" });
			expect(configured).toContain("anthropic/sonnet");
			const files = await writeClaudeAgents(workspace, validateClaudeModel("sonnet"));
			const executor = await (await import("node:fs/promises")).readFile(files.executor, "utf8");
			const scout = await (await import("node:fs/promises")).readFile(files.scout, "utf8");
			expect(executor).toContain("name: fusion-executor");
			expect(executor).toContain("model: sonnet");
			expect(executor).toContain("You are the Fusion executor");
			expect(scout).toContain("tools: Read, Grep, Glob, WebFetch, WebSearch");
			expect(scout).toContain("You are the Fusion scout");
		} finally {
			await sidecar.close();
		}
	});

	test("the scout follows the executor by default and escalates once to the supervisor", async () => {
		const workspace = await tempWorkspace();
		const { sidecar } = await sidecarFor(workspace);
		const previousRoot = process.env.CLAUDE_PLUGIN_ROOT;
		try {
			process.env.CLAUDE_PLUGIN_ROOT = process.cwd();
			await call(sidecar, "fusion_configure", { model: "opus" });
			await call(sidecar, "fusion_configure", { role: "supervisor", model: "fable" });
			await call(sidecar, "fusion_start", { task: "edit the seed file" });
			expect(await call(sidecar, "fusion_scout", { questions: ["where?"] })).toContain('fusion-scout", model "opus"');
			await call(sidecar, "fusion_reconcile", { result: "seed.txt:1" });
			expect(await call(sidecar, "fusion_scout", { questions: ["is it right?"], model: "supervisor" })).toContain('fusion-scout", model "fable"');
			await call(sidecar, "fusion_reconcile", { result: "yes" });
			expect(await callError(sidecar, "fusion_scout", { questions: ["again?"], model: "supervisor" })).toContain("Supervisor scout limit");
			await call(sidecar, "fusion_configure", { role: "scout", model: "supervisor" });
			expect(JSON.parse(await readFile(join(workspace, ".claude", "fusion-config.json"), "utf8")).scout).toBe("supervisor");
			expect(await call(sidecar, "fusion_scout", { questions: ["more?"], model: "supervisor" })).toContain('model "fable"');
		} finally {
			if (previousRoot === undefined) delete process.env.CLAUDE_PLUGIN_ROOT;
			else process.env.CLAUDE_PLUGIN_ROOT = previousRoot;
			await sidecar.close();
		}
	});

	test("each role keeps its own model and the plugin's delegation names the agent to launch", async () => {
		const workspace = await tempWorkspace();
		const { sidecar } = await sidecarFor(workspace);
		const previousRoot = process.env.CLAUDE_PLUGIN_ROOT;
		try {
			process.env.CLAUDE_PLUGIN_ROOT = process.cwd();
			await call(sidecar, "fusion_configure", { model: "opus" });
			await call(sidecar, "fusion_configure", { role: "scout", model: "sonnet" });
			expect(JSON.parse(await readFile(join(workspace, ".claude", "fusion-config.json"), "utf8"))).toEqual({ executor: "opus", scout: "sonnet" });
			await expect(readFile(join(workspace, ".claude", "agents", "fusion-executor.md"), "utf8")).rejects.toThrow();
			expect(await callError(sidecar, "fusion_configure", { model: "claude-opus-5-5" })).toContain("tier name");
			await call(sidecar, "fusion_configure", { role: "supervisor", model: "opus", effort: "low" });
			await call(sidecar, "fusion_configure", { effort: "high" });
			expect(JSON.parse(await readFile(join(workspace, ".claude", "fusion-config.json"), "utf8"))).toEqual({ executor: "opus", scout: "sonnet", supervisor: "opus", effort: { supervisor: "low", executor: "high" } });

			await call(sidecar, "fusion_start", { task: "edit the seed file" });
			const scout = await call(sidecar, "fusion_scout", { questions: ["where is the seed?"] });
			expect(scout).toContain('subagent_type "fusion-claudecode:fusion-scout", model "sonnet"');
			await call(sidecar, "fusion_reconcile", { result: "seed.txt:1" });
			const delegation = await call(sidecar, "fusion_delegate", { action: "execute", title: "edit", brief: "Change seed.txt." });
			expect(delegation).toContain('subagent_type "fusion-claudecode:fusion-executor", model "opus", effort "high"');
		} finally {
			if (previousRoot === undefined) delete process.env.CLAUDE_PLUGIN_ROOT;
			else process.env.CLAUDE_PLUGIN_ROOT = previousRoot;
			await sidecar.close();
		}
	});

	test("the workspace installer writes the MCP entry, agents, and commands without touching other servers", async () => {
		const workspace = await tempWorkspace();
		const { writeFile: write } = await import("node:fs/promises");
		await write(join(workspace, ".mcp.json"), JSON.stringify({ mcpServers: { other: { command: "keep-me" } } }));
		const { installClaudeWorkspace } = await import("../src/claudecode/install.ts");
		const result = await installClaudeWorkspace(workspace, "haiku");
		const config = JSON.parse(await (await import("node:fs/promises")).readFile(result.mcpConfig, "utf8"));
		expect(config.mcpServers.other).toEqual({ command: "keep-me" });
		expect(config.mcpServers.fusion.command).toBe("bun");
		expect(config.mcpServers.fusion.args[0]).toContain("src/claudecode/main.ts");
		expect(config.mcpServers.fusion.env.FUSION_WORKSPACE).toBe(workspace);
		const executor = await (await import("node:fs/promises")).readFile(result.agents.executor, "utf8");
		expect(executor).toContain("model: haiku");
		expect(result.commands).toHaveLength(7);
		for (const command of result.commands) expect(command).toContain(".claude/commands");
		const run = await (await import("node:fs/promises")).readFile(join(workspace, ".claude", "commands", "fusion-run.md"), "utf8");
		expect(run).toContain("Call the fusion_start tool");
	});

	test("registerUserScope uses the documented CLI with the absolute entry and no workspace pin", async () => {
		const { registerUserScope } = await import("../src/claudecode/install.ts");
		const calls: { command: string; args: string[] }[] = [];
		const entry = await registerUserScope(new URL("../src/claudecode/install.ts", import.meta.url).href, async (command, args) => {
			calls.push({ command, args });
			return { stdout: "", stderr: "" };
		});
		expect(calls).toHaveLength(1);
		expect(calls[0].command).toBe("claude");
		expect(calls[0].args.slice(0, 7)).toEqual(["mcp", "add", "-s", "user", "fusion", "--", "bun"]);
		expect(calls[0].args[7]).toContain("src/claudecode/main.ts");
		expect(entry).toBe(calls[0].args[7]);
		expect(calls[0].args.some((argument) => argument.includes("FUSION_WORKSPACE"))).toBe(false);
	});

	test("creating a sidecar writes no state file until a run starts or a model is configured", async () => {
		const workspace = await tempWorkspace();
		const roots = await sidecarRoots();
		const { readdir } = await import("node:fs/promises");
		const { sidecar } = await sidecarFor(workspace, roots);
		try {
			expect(await readdir(roots.stateRoot).then((entries) => entries.length, () => 0)).toBe(0);
			await call(sidecar, "fusion_start", { task: "lazy state check" });
			expect((await readdir(roots.stateRoot)).length).toBe(1);
			await call(sidecar, "fusion_reset");
		} finally {
			await sidecar.close();
		}
	});

	test("the sidecar writes the mod's workspace status snapshot and removes it on reset", async () => {
		const workspace = await tempWorkspace();
		const { sidecar } = await sidecarFor(workspace);
		const { readFile, rm } = await import("node:fs/promises");
		try {
			await call(sidecar, "fusion_start", { task: "snapshot check" });
			const snapshot = JSON.parse(await readFile(join(workspace, ".claude", "fusion-status.json"), "utf8"));
			expect(snapshot.phase).toBe("planning");
			expect(snapshot.runId).toBeTruthy();
			await call(sidecar, "fusion_reset");
			await expect(readFile(join(workspace, ".claude", "fusion-status.json"), "utf8")).rejects.toThrow();
			void rm;
		} finally {
			await sidecar.close();
		}
	});

	test("the plugin's committed agent files match the generators (no drift)", async () => {
		const { executorAgentMarkdown, scoutAgentMarkdown, validateClaudeModel } = await import("../src/claudecode/service.ts");
		const { readFile } = await import("node:fs/promises");
		expect(await readFile("agents/fusion-executor.md", "utf8")).toBe(executorAgentMarkdown(validateClaudeModel("sonnet")));
		expect(await readFile("agents/fusion-scout.md", "utf8")).toBe(scoutAgentMarkdown(validateClaudeModel("sonnet")));
	});

	test("the doctor reports the sidecar backend honestly", async () => {
		const workspace = await tempWorkspace();
		const { sidecar } = await sidecarFor(workspace);
		try {
			const doctor = await call(sidecar, "fusion_doctor");
			expect(doctor).toContain("claude-code sidecar (shape A");
			expect(doctor).toContain("fusion-executor");
			expect(doctor.toLowerCase()).toContain("ownership");
		} finally {
			await sidecar.close();
		}
	});

	test("the doctor is plugin-aware: a fresh plugin install is not warned, and the shipped models are reported honestly", async () => {
		const workspace = await tempWorkspace();
		const { sidecar } = await sidecarFor(workspace);
		const previousRoot = process.env.CLAUDE_PLUGIN_ROOT;
		try {
			// Claude Code exports CLAUDE_PLUGIN_ROOT to the plugin's stdio MCP
			// servers; this repo's own agents/ directory plays that role.
			process.env.CLAUDE_PLUGIN_ROOT = process.cwd();
			const pluginDoctor = await call(sidecar, "fusion_doctor");
			expect(pluginDoctor).toContain("fusion-claudecode:fusion-executor");
			expect(pluginDoctor).toContain("sonnet (the plugin's shipped default)");
			expect(pluginDoctor).toContain("the executor's model");
			expect(pluginDoctor).not.toContain("not visible");

			// Without the plugin context, the same fresh workspace keeps the
			// honest warning — and its guided advice is now rendered.
			delete process.env.CLAUDE_PLUGIN_ROOT;
			const workspaceDoctor = await call(sidecar, "fusion_doctor");
			expect(workspaceDoctor).toContain("fusion-executor not visible");
			expect(workspaceDoctor).toContain("run fusion_configure to write it");
			expect(workspaceDoctor).not.toContain("fusion-claudecode:fusion-executor");
		} finally {
			if (previousRoot === undefined) delete process.env.CLAUDE_PLUGIN_ROOT;
			else process.env.CLAUDE_PLUGIN_ROOT = previousRoot;
			await sidecar.close();
		}
	});

	test("the plugin manifest declares its license and stays in step with the package", async () => {
		const manifest = JSON.parse(await readFile(".claude-plugin/plugin.json", "utf8"));
		const pkg = JSON.parse(await readFile("package.json", "utf8"));
		expect(manifest.license).toBe("MIT");
		expect(manifest.license).toBe(pkg.license);
		expect(manifest.version).toBe(pkg.version);
		const license = await readFile("LICENSE", "utf8");
		expect(license).toContain("MIT License");
		expect(license).toContain("liodali");
	});
});
