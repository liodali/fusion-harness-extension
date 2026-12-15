/** The Claude Code sidecar: Fusion's run service as an MCP server process.
 *
 * Shape A of the porting map (`docs/porting-map-claude-codex.md`): the
 * supervisor is the Claude Code session itself; the executor and scout are
 * Claude Code subagents (`fusion-executor`, `fusion-scout`, contributed as
 * agent-definition files); the sidecar owns the protocol state, the shared
 * ownership registry, and guided recovery. Delegation is textual: the
 * `fusion_delegate` tool returns a delegation package the supervisor relays
 * to the subagent through the host's native delegation mechanism, and the
 * subagent's final message comes back through `fusion_reconcile`. Every
 * capability the host cannot enforce is reported as absent — this adapter
 * claims less than the OpenCode host, never more:
 *
 * - completion proof is the supervisor-relayed report, not a structured
 *   native notification (`activeTurnReattach: false`, and the evidence
 *   check verifies claimed files against the real workspace diff);
 * - the scout's read-only-ness is enforced by the agent's tool allowlist
 *   (`readOnlyScout: true`) while its tool-call ceiling is not
 *   (`exactScoutToolLimit: false`);
 * - usage is not observed (`workerEvents: false`): budget accounting is
 *   honest about unknown costs.
 */

import { FusionController } from "../core/controller.ts";
import type { LifecycleState } from "../core/workflow.ts";
import { SCOUT_MODEL_PARAMETER_DESCRIPTION, scoutModelFor, type ScoutModelSetting } from "../core/scout.ts";
import { readRunManifest, type RunManifest } from "../core/manifest.ts";
import { deriveRecoveryGuidance, describeRecoveryGuidance, isRecoveryOwed, resolveCommandEntry, resolveOperatorCommand, type RecoveryGuidance } from "../core/guidance.ts";
import { buildDoctorReport, describeDoctorReport, type DoctorAgentFact, type DoctorFacts } from "../core/doctor.ts";
import { inspectOwnershipStorage, ownershipDirectory, openWorkspaceRegistry, canonicalWorkspace, type WorkspaceLease } from "../workspace/ownership.ts";
import { nodeGitExec } from "../workspace/node-git.ts";
import { snapshotWorkspace, workspaceEvidenceRefs, type GitExec, type WorkspaceSnapshot } from "../workspace/evidence.ts";
import { buildSupervisorPrompt, buildScoutPrompt, EXECUTOR_SYSTEM_PROMPT, SCOUT_SYSTEM_PROMPT } from "../prompts.ts";
import type { WorkerCapabilities, WorkerModelConfig } from "../core/worker.ts";
import type { McpToolDefinition, McpToolResult } from "../mcp/protocol.ts";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";

/** What this host adapter can honestly enforce; every field is a promise
 * to the protocol, and the doctor repeats it verbatim. */
export const CLAUDE_CAPABILITIES: WorkerCapabilities = {
	transcriptReopen: false,
	activeTurnReattach: false,
	durableExecution: false,
	idempotentSubmission: false,
	readOnlyScout: true,
	exactScoutToolLimit: false,
	workerAbort: false,
	workerEvents: false,
};

/** The supervisor protocol's model policy for Anthropic hosts: short names
 * for the tiers Claude Code itself accepts in agent frontmatter, plus
 * full model IDs for anything newer. Effort is a separate setting, below. */
export const CLAUDE_MODEL_CHOICES: readonly { modelId: string; label: string; note: string }[] = [
	{ modelId: "haiku", label: "Anthropic Haiku", note: "fast, low cost — the cheap executor tier" },
	{ modelId: "sonnet", label: "Anthropic Sonnet", note: "balanced — the default executor tier" },
	{ modelId: "opus", label: "Anthropic Opus", note: "the heavy executor tier for demanding briefs" },
	{ modelId: "fable", label: "Anthropic Fable", note: "the largest tier" },
];

export type ClaudeRole = "executor" | "scout";
export const CLAUDE_EFFORTS: readonly string[] = ["low", "medium", "high", "xhigh", "max"];
const DEFAULT_EXECUTOR_EFFORT = "xhigh";
export type ClaudeRoleModels = Partial<Record<ClaudeRole, WorkerModelConfig>>;

/** The per-workspace role choices. The mod writes the same file, so it is
 * read on every use and never cached. */
export const ROLE_CONFIG_PATH = join(".claude", "fusion-config.json");
const DEFAULT_ROLE_MODELS: Record<ClaudeRole, string> = { executor: "sonnet", scout: "sonnet" };

/** The Agent tool's launch option takes tier names only, not full IDs. */
const isTierName = (modelId: string) => CLAUDE_MODEL_CHOICES.some((choice) => choice.modelId === modelId);

export function validateClaudeModel(value: string): WorkerModelConfig {
	const modelId = value.trim();
	if (!modelId) throw new Error("A model is required.");
	if (CLAUDE_MODEL_CHOICES.some((choice) => choice.modelId === modelId)) return { provider: "anthropic", modelId };
	if (/^claude-[a-z0-9][a-z0-9.-]*$/i.test(modelId)) return { provider: "anthropic", modelId };
	throw new Error(`"${modelId}" is not a Claude Code subagent model. Use one of ${CLAUDE_MODEL_CHOICES.map((choice) => choice.modelId).join(", ")}, or a full claude-* model ID.`);
}

const RESOLVE_ENTRY = resolveCommandEntry(import.meta.url);

interface SidecarFile {
	supervisorId: string;
}

interface ClaudeRun {
	controller: FusionController;
	runId: string;
	lease?: WorkspaceLease;
	model?: WorkerModelConfig;
	/** Snapshot captured at delegation time; a restarted run keeps none, and
	 * the reconcile output then says the file claims were not re-verified. */
	before?: WorkspaceSnapshot;
	lastResult?: RunManifest["lastResult"];
	adapterData: Record<string, unknown>;
	awaiting?: { kind: "delegation" | "scout"; requestId: string };
}

export interface ClaudeSidecarDeps {
	/** Defaults to process.cwd(); the host launches the sidecar there. */
	workspace?: string;
	/** Registry root override (tests and isolated installs). */
	ownershipRoot?: string;
	/** Per-workspace sidecar state; defaults to a sibling of the ownership dir. */
	stateRoot?: string;
	canonicalize?: (cwd: string) => Promise<string>;
	gitExec?: GitExec;
	now?: () => number;
}

export interface ClaudeSidecar {
	readonly workspace: string;
	readonly supervisorId: string;
	tools: readonly McpToolDefinition[];
	call: (name: string, input: Record<string, unknown>) => Promise<McpToolResult>;
	close: () => Promise<void>;
}

function freshState(): LifecycleState {
	return { runActive: false, phase: "idle", settleNudges: 0, delegating: false, executed: false, revisions: 0, finalFixUsed: false, resumePending: false, scoutCalls: 0 };
}

function textResult(text: string, isError = false): McpToolResult {
	return { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) };
}

function requireString(input: Record<string, unknown>, key: string, label: string): string {
	const value = input[key];
	if (typeof value !== "string" || !value.trim()) throw new Error(`${label} is required.`);
	return value.trim();
}

export async function createClaudeSidecar(fusionVersion: string, deps: ClaudeSidecarDeps = {}): Promise<ClaudeSidecar> {
	const canonicalize = deps.canonicalize ?? canonicalWorkspace;
	const gitExec: GitExec = deps.gitExec ?? nodeGitExec;
	const workspace = await canonicalize(deps.workspace ?? process.cwd());
	const ownershipRoot = deps.ownershipRoot;
	const stateRoot = deps.stateRoot ?? join(dirname(ownershipDirectory()), "claudecode");
	const statePath = join(stateRoot, `${createHash("sha256").update(workspace).digest("hex")}.json`);
	await mkdir(stateRoot, { recursive: true, mode: 0o700 }).catch(() => {});
	let sidecarFile: SidecarFile = { supervisorId: `claude:${randomUUID()}` };
	try {
		const stored: unknown = JSON.parse(await readFile(statePath, "utf8"));
		if (typeof stored === "object" && stored !== null && typeof (stored as SidecarFile).supervisorId === "string" && (stored as SidecarFile).supervisorId) sidecarFile = stored as SidecarFile;
	} catch { /* a missing or unreadable state file starts fresh; ownership keeps the authority. */ }
	const persistSidecarFile = async () => { await mkdir(stateRoot, { recursive: true, mode: 0o700 }).catch(() => {}); await writeFile(statePath, JSON.stringify(sidecarFile), { mode: 0o600 }).catch(() => {}); };
	// The state file is written lazily (first start or configure), never at
	// boot: a user-scoped sidecar runs in every Claude Code session on the
	// machine, and merely opening a project must not leave Fusion state
	// behind. The registry row - not this file - is the run authority.

	const roleConfigPath = join(workspace, ROLE_CONFIG_PATH);
	/** The file as stored: the supervisor's entries belong to the mod, so a
	 * write keeps what it does not change. */
	async function readStoredConfig(): Promise<Record<string, unknown> & { effort?: Record<string, unknown> }> {
		try {
			const stored: unknown = JSON.parse(await readFile(roleConfigPath, "utf8"));
			if (typeof stored === "object" && stored !== null && !Array.isArray(stored)) return stored as Record<string, unknown>;
		} catch { /* no choices yet */ }
		return {};
	}

	async function readRoleEffort(role: ClaudeRole): Promise<string | undefined> {
		const value = (await readStoredConfig()).effort?.[role];
		return typeof value === "string" && CLAUDE_EFFORTS.includes(value) ? value : undefined;
	}

	/** A missing file or an invalid entry reads as "no choice": the file sits
	 * in the workspace, so its content is never trusted. */
	async function readRoleModels(options: { resolveScout?: boolean } = {}): Promise<ClaudeRoleModels> {
		const models: ClaudeRoleModels = {};
		try {
			const stored = JSON.parse(await readFile(roleConfigPath, "utf8")) as Record<string, unknown>;
			for (const role of ["executor", "scout"] as const) {
				const value = stored?.[role];
				if (typeof value !== "string") continue;
				try { models[role] = validateClaudeModel(value); } catch { /* ignored */ }
			}
		} catch { /* no choices yet */ }
		// The scout follows the executor unless a tier was chosen for it.
		if (options.resolveScout !== false && !models.scout && await scoutSetting() === "executor") models.scout = models.executor ?? validateClaudeModel(DEFAULT_ROLE_MODELS.executor);
		return models;
	}

	/** "executor" (the default, also when a tier is stored) or "supervisor". */
	async function scoutSetting(): Promise<ScoutModelSetting> {
		return (await readStoredConfig()).scout === "supervisor" ? "supervisor" : "executor";
	}

	/** The scout's launch line for one call: its configured model, or the
	 * supervisor's for a supervisor scout or an escalated call. */
	async function scoutLaunchLine(model: ScoutModelSetting): Promise<string> {
		if (model === "executor") return launchLine("scout", (await readRoleModels()).scout);
		const supervisor = (await readStoredConfig()).supervisor;
		if (typeof supervisor === "string" && isTierName(supervisor)) return launchLine("scout", { provider: "anthropic", modelId: supervisor });
		const line = await launchLine("scout", undefined);
		return `${line.slice(0, -1)}, model set to the tier you, the supervisor, are running on.`;
	}

	/** How the supervisor must launch a role. The plugin's agents are
	 * namespaced and take the model at launch; a plain sidecar uses the
	 * workspace agent files, which carry the model. */
	async function launchLine(role: ClaudeRole, model: WorkerModelConfig | undefined): Promise<string> {
		const plugin = !!process.env.CLAUDE_PLUGIN_ROOT;
		const override = plugin && model && isTierName(model.modelId) ? `, model "${model.modelId}"` : "";
		const effort = plugin ? await readRoleEffort(role) : undefined;
		return `Launch it with the Agent tool: subagent_type "${plugin ? "fusion-claudecode:" : ""}fusion-${role}"${override}${effort ? `, effort "${effort}"` : ""}.`;
	}

	const registry = await openWorkspaceRegistry(ownershipRoot);
	const services = { now: deps.now ?? (() => Date.now()), newRunId: () => randomUUID(), newRequestId: (action: string) => `Fusion ${action} ${randomUUID()}` };
	let run: ClaudeRun | undefined;
	let foreignRecord: RunManifest | undefined;
	const sharedSaved = await registry.inspect(workspace).catch(() => undefined);
	if (sharedSaved) {
		const saved = sharedSaved.manifest;
		if (saved.owner.harness === "claude") {
			// The retained run reattaches like the OpenCode host: the registry
			// row is the authority, the lease reclaims with its own token, and
			// the controller resumes from the persisted state. A claim failure
			// (for example a regenerated sidecar identity) keeps the record
			// recoverable instead of bricking the sidecar at startup.
			try {
				const controller = new FusionController({ ...saved.state, delegating: false }, services);
				if (saved.pending) controller.setPending(saved.pending);
				controller.setUncertain(saved.recovery !== "settled");
				run = { controller, runId: saved.runId, model: saved.model, lastResult: saved.lastResult, adapterData: { ...(saved.adapterData as Record<string, unknown> | undefined) }, ...(saved.pending ? { awaiting: { kind: "delegation", requestId: saved.pending.requestId } } : {}) };
				run.lease = await registry.claim(saved, sharedSaved.token);
			} catch { foreignRecord = saved; run = undefined; }
		} else foreignRecord = saved;
	}

	/** The same manifest discipline as the other hosts: the lease is the
	 * persisted authority and always carries the retained request identity. */
	function manifest(active: ClaudeRun): RunManifest {
		const pending = active.controller.pending;
		return readRunManifest({
			version: 2,
			runId: active.runId,
			owner: { harness: "claude", supervisorId: sidecarFile.supervisorId, workspace },
			state: { ...active.controller.state, delegating: !!pending && active.controller.state.delegating },
			capabilities: CLAUDE_CAPABILITIES,
			recovery: pending ? "pending" : active.controller.uncertain ? "manual" : "settled",
			pending,
			lastResult: active.lastResult,
			model: active.model,
			adapterData: active.adapterData,
		}, { harness: "claude", workspace });
	}

	async function persist(active: ClaudeRun, settled = false): Promise<void> {
		if (!active.lease) throw new Error("Fusion workspace has not been claimed.");
		const value = { ...manifest(active), ...(settled ? { recovery: "settled" as const } : {}) };
		await active.lease.save(value);
		// The mod's band reads this snapshot: a small JSON file inside the
		// workspace (`.claude/fusion-status.json`), written on every persisted
		// state change. It is a cache of the manifest - the registry row
		// remains the authority - and its absence reads as "no run".
		await writeStatusSnapshot(active);
	}

	async function writeStatusSnapshot(active?: ClaudeRun): Promise<void> {
		const path = join(workspace, ".claude", "fusion-status.json");
		try {
			if (!active || (!active.controller.state.runActive && !active.controller.pending && !active.controller.uncertain && !active.lastResult && !active.awaiting)) { await (await import("node:fs/promises")).rm(path, { force: true }); return; }
			await mkdir(join(workspace, ".claude"), { recursive: true });
			const pending = active.controller.pending;
			const snapshot = { runId: active.runId, phase: active.controller.state.phase, executed: active.controller.state.executed, revisions: active.controller.state.revisions, finalFixUsed: active.controller.state.finalFixUsed, scoutCalls: active.controller.state.scoutCalls, model: active.model, pending: pending ? { action: pending.action, requestId: pending.requestId } : undefined, awaiting: active.awaiting, stop: active.adapterData.fusionStop, lastResult: active.lastResult ? { status: active.lastResult.status, requestId: active.lastResult.requestId } : undefined, updatedAt: new Date().toISOString() };
			await (await import("node:fs/promises")).writeFile(path, JSON.stringify(snapshot), { mode: 0o644 });
		} catch { /* the band degrades to "no run"; the manifest is the authority. */ }
	}

	/** The guided-recovery names for this host. */
	function guidanceLine(guidance: RecoveryGuidance, runId?: string): string {
		return describeRecoveryGuidance(guidance, {
			resume: "fusion_resume",
			reconcile: "fusion_reconcile",
			delegate: "fusion_delegate",
			reset: "fusion_reset",
			startRun: "fusion-start (the fusion_start tool)",
			resolveCommand: resolveOperatorCommand({ entry: RESOLVE_ENTRY, workspace, runId, requestId: guidance.pending?.requestId }),
		});
	}
	function recoveryPayload(guidance: RecoveryGuidance) {
		return { action: guidance.action, category: guidance.category, reason: guidance.reason, confirmationRequired: guidance.confirmationRequired, owed: isRecoveryOwed(guidance.action), ...(guidance.pending ? { pending: guidance.pending } : {}) };
	}
	/** The v0.1.9 discipline: a foreign owner is refused with its full
	 * story, never a dead-end instruction. */
	function foreignRefusal(): string {
		const record = foreignRecord;
		if (!record) return "Another Fusion session owns this workspace. Recover in that run's owning session, or resolve it explicitly after confirming its worker stopped; fusion_status shows the guided recovery.";
		const guidance = deriveRecoveryGuidance({ ownership: "foreign", owner: record.owner, pending: record.pending, terminal: record.recovery === "settled" ? "none" : "unprovable", capabilities: record.capabilities });
		return `Another Fusion run owns this workspace (run ${record.runId}, owner ${record.owner.harness}:${record.owner.supervisorId}${record.pending ? `, pending ${record.pending.action}` : ""}). ${guidanceLine(guidance, record.runId)} fusion_status and fusion_doctor show the full guided recovery.`;
	}

	function ensureRun(): ClaudeRun {
		if (!run) throw new Error("No Fusion run in this session. Start one with the fusion_start tool.");
		return run;
	}

	const tool = (name: string, description: string, inputSchema: Record<string, unknown>, handler: (input: Record<string, unknown>) => Promise<McpToolResult> | McpToolResult): McpToolDefinition & { handler: typeof handler } =>
		({ name, description, inputSchema, handler });

	const definitions = [
		tool("fusion_start", "Start a Fusion run in this workspace and return the supervisor protocol to follow. The supervisor (this Claude Code session) investigates, formulates the brief, and delegates to the fusion-executor subagent; the run owns the workspace until fusion_reset.", { type: "object", properties: { task: { type: "string", description: "The user's original task, verbatim." } }, required: ["task"] }, async (input) => {
			if (foreignRecord) throw new Error(foreignRefusal());
			if (run && (run.controller.state.runActive || run.controller.state.executed || run.controller.pending || run.controller.uncertain)) {
				const guidance = deriveRecoveryGuidance({ ownership: "own", pending: run.controller.pending, terminal: run.controller.uncertain ? "unprovable" : "none", capabilities: CLAUDE_CAPABILITIES, executed: run.controller.state.executed });
				throw new Error(`Finish and reset the existing Fusion run before starting another. ${guidanceLine(guidance, run.runId)}`);
			}
			const task = requireString(input, "task", "A task");
			const controller = run?.controller ?? new FusionController(freshState(), services);
			controller.start(task);
			const models = await readRoleModels();
			const active: ClaudeRun = run ?? { controller, runId: randomUUID(), adapterData: {}, ...(models.executor ? { model: models.executor } : {}) };
			if (!active.lease) {
				try { active.lease = await registry.claim(manifest(active)); }
				catch (error) {
					const record = (await registry.inspect(workspace).catch(() => undefined))?.manifest;
					if (!record) throw error;
					const guidance = deriveRecoveryGuidance({ ownership: "foreign", owner: record.owner, pending: record.pending, terminal: record.recovery === "settled" ? "none" : "unprovable", capabilities: record.capabilities });
					throw new Error(`${error instanceof Error ? error.message : String(error)} ${guidanceLine(guidance, record.runId)} fusion_status and fusion_doctor show the full guided recovery.`);
				}
			}
			run = active;
			await persistSidecarFile();
			await persist(active);
			return textResult(`Fusion run ${active.runId} started for this workspace; the workspace is now owned by this session until fusion_reset.\n\nSupervisor protocol to follow for this run:\n\n${buildSupervisorPrompt(task, `the fusion-executor subagent (Claude Code subagent, model ${active.model?.modelId ?? DEFAULT_ROLE_MODELS.executor})`)}`);
		}),
		tool("fusion_delegate", "Delegate a decided implementation brief to the Fusion executor. Returns a delegation package: relay its delegation text to the fusion-executor subagent exactly as written, and when the subagent returns, call fusion_reconcile with its final message verbatim. Use action execute once, then up to three revise calls and one final_fix after the acceptance audit.", { type: "object", properties: { action: { type: "string", enum: ["execute", "revise", "final_fix"], description: "The protocol step." }, title: { type: "string", description: "A short title for the delegation." }, brief: { type: "string", description: "The self-contained brief the executor receives; it must stand alone." } }, required: ["action", "title", "brief"] }, async (input) => {
			const active = ensureRun();
			if (foreignRecord) throw new Error(foreignRefusal());
			if (active.awaiting) throw new Error(`A ${active.awaiting.kind} delegation is already outstanding (request ${active.awaiting.requestId}). Settle it first: relay its package, then call fusion_reconcile with the result.`);
			const action = requireString(input, "action", "An action") as "execute" | "revise" | "final_fix";
			if (!["execute", "revise", "final_fix"].includes(action)) throw new Error(`Invalid delegation action: ${action}.`);
			const brief = requireString(input, "brief", "A brief");
			const error = active.controller.beginDelegation(action, CLAUDE_CAPABILITIES, brief);
			if (error) throw new Error(error);
			const pending = active.controller.pending;
			if (!pending) throw new Error("Fusion delegation lost its pending request identity.");
			if (action === "execute") active.controller.startExecution(active.controller.state.originalTask ?? active.controller.state.task ?? brief, brief);
			active.controller.setPhase(action === "execute" ? "executing" : action === "revise" ? "revising" : "finalizing");
			active.model = (await readRoleModels()).executor;
			active.before = await snapshotWorkspace(workspace, gitExec);
			active.awaiting = { kind: "delegation", requestId: pending.requestId };
			await persist(active);
			const prompt = active.controller.delegationPrompt(action, brief, action !== "execute");
			return textResult(`Fusion delegation recorded (request ${pending.requestId}). Relay the delegation text below to the fusion-executor subagent — nothing else, exactly as written. ${await launchLine("executor", active.model)}\n\n----- delegation text -----\n${prompt}\n----- end delegation text -----\n\nWhen the subagent returns, call the fusion_reconcile tool with its final message verbatim (including any fenced json report block). If the subagent cannot start or errors out, call fusion_reconcile with a short note of what happened instead.`);
		}),
		tool("fusion_scout", "Ask the read-only Fusion scout a set of codebase questions. Returns a scout package: relay its questions to the fusion-scout subagent (read-only by its tool allowlist), then call fusion_reconcile with its findings verbatim.", { type: "object", properties: { questions: { type: "array", items: { type: "string" }, description: "Read-only questions about the codebase." }, model: { type: "string", enum: ["supervisor"], description: SCOUT_MODEL_PARAMETER_DESCRIPTION } }, required: ["questions"] }, async (input) => {
			const active = ensureRun();
			if (active.awaiting) throw new Error(`A ${active.awaiting.kind} delegation is already outstanding (request ${active.awaiting.requestId}). Settle it with fusion_reconcile first.`);
			const questions = Array.isArray(input.questions) ? input.questions.flatMap((question) => (typeof question === "string" && question.trim() ? [question.trim()] : [])) : [];
			if (questions.length === 0) throw new Error("At least one question is required.");
			if (input.model !== undefined && input.model !== "supervisor") throw new Error('Invalid scout model: use "supervisor" or leave it out.');
			const scoutChoice = scoutModelFor(await scoutSetting(), input.model);
			const error = active.controller.beginScout({ escalated: scoutChoice.escalated });
			if (error) throw new Error(error);
			const requestId = services.newRequestId("scout");
			active.awaiting = { kind: "scout", requestId };
			active.adapterData = { ...active.adapterData, fusionAwait: active.awaiting };
			await persist(active);
			return textResult(`Fusion scout request recorded (${requestId}). Relay the questions below to the fusion-scout subagent — nothing else, exactly as written. ${await scoutLaunchLine(scoutChoice.model)}\n\n----- scout questions -----\n${buildScoutPrompt(questions)}\n----- end scout questions -----\n\nWhen the subagent returns, call the fusion_reconcile tool with its findings verbatim.`);
		}),
		tool("fusion_reconcile", "Settle the outstanding delegation or scout with the worker's final message. The executor's report block is parsed and its claimed files are verified against the real workspace diff; the persisted record keeps the evidence references.", { type: "object", properties: { result: { type: "string", description: "The worker's final message, verbatim." } }, required: ["result"] }, async (input) => {
			const active = ensureRun();
			if (!active.awaiting) {
				const guidance = deriveRecoveryGuidance({ ownership: "own", pending: active.controller.pending, terminal: active.controller.uncertain ? "unprovable" : "none", capabilities: CLAUDE_CAPABILITIES, executed: active.controller.state.executed });
				throw new Error(`No delegation or scout is outstanding. ${guidanceLine(guidance, active.runId)}`);
			}
			const result = requireString(input, "result", "The worker's final message");
			if (active.awaiting.kind === "scout") {
				active.lastResult = { requestId: active.awaiting.requestId, status: "completed", text: result, evidence: [] };
				active.awaiting = undefined;
				active.adapterData = { ...active.adapterData, fusionAwait: undefined };
				await persist(active);
				return textResult(`Fusion scout request settled into the run. Findings:\n\n${result}\n\nUse them to formulate the executor brief; the scout's read-only allowlist enforced the boundary.`);
			}
			const pending = active.controller.pending;
			if (!pending || pending.requestId !== active.awaiting.requestId) throw new Error(`The retained delegation (${active.awaiting.requestId}) no longer matches the controller's pending request. Inspect fusion_status before settling anything.`);
			const { report } = active.controller.executorReport(result);
			// Evidence honesty: the claimed files are checked against the real
			// diff when the pre-delegation snapshot is available; a restarted
			// run says it could not re-verify instead of implying it did.
			let evidence: string[] | undefined;
			let evidenceNote: string;
			if (active.before) {
				const touched = new Set(report.files_changed.map((file) => file.path));
				const refs = await workspaceEvidenceRefs(active.before, gitExec, touched);
				evidence = refs ?? [];
				const verified = report.files_changed.filter((file) => refs?.some((ref) => ref === `git:${file.path}` || ref === `new:${file.path}`));
				evidenceNote = refs === undefined
					? "the workspace diff could not be read, so the file claims are recorded but unverified"
					: verified.length === report.files_changed.length && report.files_changed.length > 0
						? `all ${report.files_changed.length} claimed file(s) matched the workspace diff`
						: `${verified.length}/${report.files_changed.length} claimed file(s) matched the workspace diff${refs && refs.length > 0 ? "" : "; the diff shows no matching changes"}`;
			} else evidenceNote = "the pre-delegation snapshot is unavailable (the sidecar restarted), so the file claims are recorded but unverified";
			await active.controller.persistSettlement("completed", async () => {
				active.lastResult = { requestId: pending.requestId, status: "completed", text: result, ...(evidence && evidence.length > 0 ? { evidence } : {}) };
			});
			active.controller.endDelegation(pending.action);
			active.controller.setUncertain(false);
			active.awaiting = undefined;
			active.before = undefined;
			await persist(active);
			const files = report.files_changed.map((file) => `${file.path} (${file.change})`).join("; ");
			const checks = report.checks.map((check) => `${check.command}: ${check.result}${check.note ? ` (${check.note})` : ""}`).join("; ");
			return textResult(`Fusion delegation settled as completed (request ${pending.requestId}). Report status: ${report.status}. Summary: ${report.summary}\nFiles: ${files || "(none claimed)"} — ${evidenceNote}.\nChecks: ${checks || "(none reported)"}\nBlockers: ${report.blockers.join("; ") || "(none)"}\n\nNext: audit the working tree and the report yourself; then fusion_delegate revise (up to three) or final_fix (once), or fusion_reset when the run is done. Usage is not observed on this host: no token or cost figures are claimed.`);
		}),
		tool("fusion_amend", "Record something the user added while the Fusion run is in progress. It becomes part of the run's task; if the executor was already delegated to, the next fusion_delegate revise (which does not count toward the revision limit) or final_fix carries it. Pass the user's words verbatim.", { type: "object", properties: { text: { type: "string", description: "The user's addition, verbatim." } }, required: ["text"] }, async (input) => {
			const active = ensureRun();
			const text = typeof input.text === "string" ? input.text.trim() : "";
			if (!text) throw new Error("Pass the user's addition as text.");
			const { phase } = active.controller.state;
			if (phase === "complete" || phase === "failed") throw new Error("This Fusion run is finished; treat the message as a new request.");
			active.controller.amend(text);
			await persist(active);
			return textResult(active.controller.state.amendmentPending
				? "Recorded. The executor has already been delegated to: send this change with fusion_delegate action \"revise\" (it does not count toward the revision limit), and check it in your final audit."
				: "Recorded. Include it in the brief when you delegate, and check it in your final audit.");
		}),
		tool("fusion_stop", "Stop the outstanding delegation: the retained request is settled as cancelled and the supervisor decides the next step. The workspace stays owned until fusion_reset.", { type: "object", properties: { reason: { type: "string", description: "Why the delegation is stopped." } } }, async (input) => {
			const active = ensureRun();
			const reason = typeof input.reason === "string" && input.reason.trim() ? input.reason.trim() : "operator stop";
			if (!active.awaiting) throw new Error("No delegation or scout is outstanding; nothing to stop.");
			const requestId = active.awaiting.requestId;
			if (active.awaiting.kind === "delegation") {
				const pending = active.controller.pending;
				if (pending && pending.requestId === requestId) {
					await active.controller.persistSettlement("cancelled", async () => {
						active.lastResult = { requestId, status: "cancelled", text: reason };
					});
					active.controller.endDelegation(pending.action);
				}
			}
			active.awaiting = undefined;
			active.adapterData = { ...active.adapterData, fusionStop: { requestId, reason, state: "confirmed", terminal: "cancelled", updatedAt: Date.now() } };
			await persist(active);
			return textResult(`Fusion request ${requestId} stopped and settled as cancelled: ${reason}. The workspace remains owned by the run until fusion_reset; review the working tree before further work.`);
		}),
		tool("fusion_reset", "Finish the run and release the workspace ownership once nothing is unsettled. Refuses (with the guided recovery) while a delegation is outstanding or the outcome is uncertain.", { type: "object", properties: {} }, async () => {
			const active = run;
			if (!active) return textResult("No Fusion run in this session; nothing to reset.");
			const pending = active.controller.pending;
			// The run stays active (runActive) between settlements by design —
			// revise and final_fix continue it — so activity alone never blocks
			// the reset; only unsettled work does.
			if (pending || active.controller.uncertain) {
				const guidance = deriveRecoveryGuidance({ ownership: "own", pending, terminal: active.controller.uncertain ? "unprovable" : "none", capabilities: CLAUDE_CAPABILITIES, executed: active.controller.state.executed });
				throw new Error(`Cannot reset the run while work is unsettled. ${guidanceLine(guidance, active.runId)}`);
			}
			if (active.lease) { await active.lease.release(); active.lease.close(); active.lease = undefined; }
			run = undefined;
			await writeStatusSnapshot();
			return textResult("Released settled Fusion ownership for this workspace. Review the working tree before starting another run.");
		}),
		tool("fusion_resume", "Report the retained state of the run, and reissue the outstanding delegation package (same request id) so a restarted session can finish the protocol without new work being started.", { type: "object", properties: {} }, async () => {
			if (foreignRecord) {
				const guidance = deriveRecoveryGuidance({ ownership: "foreign", owner: foreignRecord.owner, pending: foreignRecord.pending, terminal: foreignRecord.recovery === "settled" ? "none" : "unprovable", capabilities: foreignRecord.capabilities });
				return textResult(JSON.stringify({ message: "The workspace Fusion record is not attached to this sidecar; recovery happens in its owning session or through explicit operator resolution.", runId: foreignRecord.runId, owner: foreignRecord.owner, recovery: foreignRecord.recovery, pending: foreignRecord.pending, guidedRecovery: recoveryPayload(guidance), nextAction: guidanceLine(guidance, foreignRecord.runId) }));
			}
			const active = run;
			if (!active) return textResult("No Fusion run in this session.");
			const pending = active.controller.pending;
			if (!pending) {
				const guidance = deriveRecoveryGuidance({ ownership: "own", pending: undefined, terminal: active.controller.uncertain ? "unprovable" : "none", capabilities: CLAUDE_CAPABILITIES, executed: active.controller.state.executed });
				return textResult(JSON.stringify({ ...active.controller.state, runId: active.runId, guidedRecovery: recoveryPayload(guidance), nextAction: guidanceLine(guidance, active.runId) }));
			}
			// Textual reattachment: the SAME request identity is reissued, never
			// a new submission.
			const brief = active.controller.state.executorBrief;
			const prompt = active.controller.delegationPrompt(pending.action, brief ?? "(the retained brief is unavailable)", true);
			return textResult(`The run retains an outstanding ${pending.action} delegation (request ${pending.requestId}). Reissue it to the fusion-executor subagent with the SAME request identity — never as new work. ${await launchLine("executor", (await readRoleModels()).executor)}\n\n----- delegation text -----\n${prompt}\n----- end delegation text -----\n\nWhen the subagent returns, call fusion_reconcile with its final message verbatim.`);
		}),
		tool("fusion_status", "The run's full state as JSON: protocol phase, pending request, guided recovery with its one recommended next action, and the current model configuration.", { type: "object", properties: {} }, async () => {
			if (!run) {
				if (foreignRecord) {
					const guidance = deriveRecoveryGuidance({ ownership: "foreign", owner: foreignRecord.owner, pending: foreignRecord.pending, terminal: foreignRecord.recovery === "settled" ? "none" : "unprovable", capabilities: foreignRecord.capabilities });
					return textResult(JSON.stringify({ message: "Another Fusion run owns this workspace.", runId: foreignRecord.runId, owner: foreignRecord.owner, recovery: foreignRecord.recovery, pending: foreignRecord.pending, guidedRecovery: recoveryPayload(guidance), nextAction: guidanceLine(guidance, foreignRecord.runId) }));
				}
				return textResult("No Fusion run in this session.");
			}
			const active = run;
			const guidance = deriveRecoveryGuidance({ ownership: "own", pending: active.controller.pending, terminal: active.controller.uncertain ? "unprovable" : "none", capabilities: CLAUDE_CAPABILITIES, executed: active.controller.state.executed });
			return textResult(JSON.stringify({ ...active.controller.state, runId: active.runId, owner: { harness: "claude", supervisorId: sidecarFile.supervisorId, workspace }, workspaceClaimed: !!active.lease, model: active.model, models: await readRoleModels(), pending: active.controller.pending, awaiting: active.awaiting, lastResult: active.lastResult, stop: active.adapterData.fusionStop, capabilities: CLAUDE_CAPABILITIES, guidedRecovery: recoveryPayload(guidance), nextAction: guidanceLine(guidance, active.runId) }));
		}),
		tool("fusion_configure", "Set one Fusion role's model and/or effort in this workspace: the executor (default), the scout, or the supervisor. Model: haiku, sonnet, opus, fable, or \"default\" to clear the role; \"session\" (supervisor only) keeps the /model selection; \"executor\" or \"supervisor\" (scout only) runs the scout on that role's model (executor is the default). The plugin applies the supervisor's choice while Fusion mode is on.", { type: "object", properties: { role: { type: "string", enum: ["supervisor", "executor", "scout"], description: "Which role to configure. Defaults to executor." }, model: { type: "string", description: "haiku | sonnet | opus | fable | default | session (supervisor) | executor or supervisor (scout). Without the plugin, a full claude-* model ID also works for executor and scout." }, effort: { type: "string", enum: [...CLAUDE_EFFORTS], description: "Reasoning effort for the role." } } }, async (input) => {
			const role = typeof input.role === "string" && input.role.trim() ? input.role.trim() : "executor";
			if (role !== "supervisor" && role !== "executor" && role !== "scout") throw new Error(`Invalid role: ${role}. Use supervisor, executor or scout.`);
			const value = typeof input.model === "string" ? input.model.trim() : "";
			const effort = typeof input.effort === "string" ? input.effort.trim() : "";
			if (!value && !effort) throw new Error("A model or an effort is required.");
			if (effort && !CLAUDE_EFFORTS.includes(effort)) throw new Error(`Invalid effort: ${effort}. Use one of ${CLAUDE_EFFORTS.join(", ")}.`);
			const plugin = !!process.env.CLAUDE_PLUGIN_ROOT;
			if (role === "supervisor" && !plugin) throw new Error("Only the plugin can set the supervisor's model; without it, use /model.");
			const keep = role === "supervisor" && value === "session";
			const follow = role === "scout" && (value === "executor" || value === "supervisor");
			const model = !value || value === "default" || keep || follow ? undefined : validateClaudeModel(value);
			if (plugin && model && !isTierName(model.modelId)) throw new Error(`The plugin's agents take a tier name at launch (${CLAUDE_MODEL_CHOICES.map((choice) => choice.modelId).join(", ")}), not a full model ID.`);
			const stored = await readStoredConfig();
			const efforts = { ...stored.effort };
			if (value === "default") { delete stored[role]; delete efforts[role]; }
			else if (value) stored[role] = keep || follow ? (keep ? "session" : value) : model!.modelId;
			if (effort) efforts[role] = effort;
			stored.effort = Object.keys(efforts).length ? efforts : undefined;
			await mkdir(dirname(roleConfigPath), { recursive: true });
			await writeFile(roleConfigPath, `${JSON.stringify(stored)}\n`);
			const models = await readRoleModels();
			if (run && role === "executor" && value) { run.model = model; await persist(run); }
			let written = "";
			if (!plugin) {
				const files = await writeClaudeAgents(workspace, models.executor ?? validateClaudeModel(DEFAULT_ROLE_MODELS.executor), models.scout ?? validateClaudeModel(DEFAULT_ROLE_MODELS.scout), await readRoleEffort("executor"));
				written = ` Agent definitions written: ${files.executor}, ${files.scout}.`;
			}
			const described = [value === "default" ? "the default model and effort" : model ? `anthropic/${model.modelId}` : follow ? `the ${value}'s model` : value, effort && `effort ${effort}`].filter(Boolean).join(", ");
			return textResult(`Fusion ${role}: ${described}. Saved to ${roleConfigPath}.${written}`);
		}),
		tool("fusion_stats", "The run's protocol counters and honest cost statement. Usage is not observed on this host (settlement is textual), so no token or cost figures are claimed.", { type: "object", properties: {} }, async () => {
			const active = run;
			if (!active) return textResult("No Fusion run in this session.");
			return textResult(JSON.stringify({ runId: active.runId, phase: active.controller.state.phase, executed: active.controller.state.executed, revisions: active.controller.state.revisions, finalFixUsed: active.controller.state.finalFixUsed, scoutCalls: active.controller.state.scoutCalls, pending: active.controller.pending, awaiting: active.awaiting, model: active.model, usage: "not observed on this host (Claude Code shape A): no token or cost figures are claimed" }));
		}),
		tool("fusion_doctor", "Diagnose Fusion locally (read-only): versions, tools, agents, model, backend capabilities, ownership storage, and recovery conflicts.", { type: "object", properties: {} }, async () => {
			const ownershipProbe = await inspectOwnershipStorage(ownershipRoot).catch((error: unknown): Awaited<ReturnType<typeof inspectOwnershipStorage>> => ({ directory: "-", ready: false, initialized: false, problem: error instanceof Error ? error.message : String(error) }));
			const owned = ownershipProbe.initialized ? await registry.inspect(workspace).catch(() => undefined) : undefined;
			const conflicts: string[] = [];
			let recoveryGuidance: RecoveryGuidance | undefined;
			if (run) {
				if (run.controller.pending) conflicts.push(`a pending ${run.controller.pending.action} request is retained (${run.controller.pending.requestId})`);
				if (run.controller.uncertain) conflicts.push("the executor turn's outcome is uncertain");
				if (run.awaiting) conflicts.push(`an outstanding ${run.awaiting.kind} package awaits reconciliation (request ${run.awaiting.requestId})`);
				recoveryGuidance = deriveRecoveryGuidance({ ownership: "own", pending: run.controller.pending, terminal: run.controller.uncertain ? "unprovable" : "none", capabilities: CLAUDE_CAPABILITIES, executed: run.controller.state.executed });
			} else if (owned && owned.manifest.owner.harness !== "claude") {
				conflicts.push(`another session owns this workspace (run ${owned.manifest.runId}, owner ${owned.manifest.owner.harness}:${owned.manifest.owner.supervisorId})`);
				recoveryGuidance = deriveRecoveryGuidance({ ownership: "foreign", owner: owned.manifest.owner, pending: owned.manifest.pending, terminal: owned.manifest.recovery === "settled" ? "none" : "unprovable", capabilities: owned.manifest.capabilities });
			} else if (owned && owned.manifest.owner.harness === "claude") {
				conflicts.push(`a claude-owned record exists without an active sidecar run (run ${owned.manifest.runId}); recover in the owning session, or resolve it explicitly`);
			}
			const models = await readRoleModels({ resolveScout: false });
			const scoutChoice = await scoutSetting();
			const [shippedExecutor, shippedScout] = await Promise.all([pluginShippedModel("fusion-executor.md"), pluginShippedModel("fusion-scout.md")]);
			const facts: DoctorFacts = {
				harness: "claude",
				fusionVersion,
				hostVersion: await claudeCliVersion(),
				mode: { enabled: true, kind: "per-run protocol", hint: "fusion tools act only inside a run; fusion_start begins one" },
				tools: { expected: definitions.map((definition) => definition.name), registered: definitions.map((definition) => definition.name) },
				agents: {
					kind: "host-agents",
					contributionSupported: true,
					facts: await agentFacts(workspace),
					note: process.env.CLAUDE_PLUGIN_ROOT
						? "the plugin contributes fusion-claudecode:fusion-executor and fusion-claudecode:fusion-scout from its own agents directory; workspace .claude/agents files, when present, carry a /fusion-config choice; the scout's read-only-ness is its tool allowlist"
						: "fusion-executor and fusion-scout ship as Claude Code agent-definition files (.claude/agents); the scout's read-only-ness is its tool allowlist",
				},
				models: {
					catalogAvailable: true,
					facts: (["executor", "scout"] as const).map((role) => {
						const chosen = models[role];
						const shipped = role === "executor" ? shippedExecutor : shippedScout;
						if (role === "scout" && !chosen) return { role, label: `the ${scoutChoice}'s model`, inCatalog: true };
						return { role, label: chosen ? `anthropic/${chosen.modelId}` : shipped ? `${shipped} (the plugin's shipped default)` : `${DEFAULT_ROLE_MODELS[role]} (the default tier)`, inCatalog: true, ...(chosen ? {} : { policyNote: "no explicit selection was made; the agent files carry the default" }) };
					}),
					authProbe: "network",
					authProbeDetail: "Claude Code performs its own auth; the sidecar never probes credentials",
					note: process.env.CLAUDE_PLUGIN_ROOT
						? "role choices are passed to the plugin's agents at launch; the supervisor runs the session's own model, or in Fusion mode the configured one (opus, low effort by default)"
						: "the supervisor's model is the Claude Code session's own selection; the executor and scout models are the agent-definition files' model field",
				},
				backend: { configured: "claude-code sidecar (shape A: native subagent delegation, textual settlement via fusion_reconcile)", capabilities: CLAUDE_CAPABILITIES, available: true, note: "usage is not observed on this host; no token or cost figures are claimed" },
				ownership: { directory: ownershipProbe.directory, ready: ownershipProbe.ready, initialized: ownershipProbe.initialized, ...(ownershipProbe.entries !== undefined ? { entries: ownershipProbe.entries } : {}), ...(ownershipProbe.problem ? { problem: ownershipProbe.problem } : {}), ...(ownershipProbe.fix ? { fix: ownershipProbe.fix } : {}) },
				recovery: { conflicts, ...(recoveryGuidance ? { guidance: { line: guidanceLine(recoveryGuidance, run?.runId ?? owned?.manifest.runId), action: recoveryGuidance.action, owed: isRecoveryOwed(recoveryGuidance.action) } } : {}) },
			};
			return textResult(describeDoctorReport(buildDoctorReport(facts)).join("\n"));
		}),
	];

	const tools: McpToolDefinition[] = definitions.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
	const handlers = new Map(definitions.map((definition) => [definition.name, definition.handler]));
	return {
		workspace,
		supervisorId: sidecarFile.supervisorId,
		tools,
		async call(name, input) {
			const handler = handlers.get(name);
			if (!handler) throw new Error(`Unknown Fusion tool: ${name}.`);
			return await handler(input);
		},
		async close() { run?.lease?.close(); },
	};
}

/** The Claude Code agent-definition files Fusion contributes. The executor
 * and scout bodies are the shared system prompts every other host uses, so
 * the protocol's wording never forks per harness. */
export function executorAgentMarkdown(model: WorkerModelConfig, effort: string = DEFAULT_EXECUTOR_EFFORT): string {
	return [
		"---",
		"name: fusion-executor",
		`description: The Fusion executor: an implementation agent driven only by the Fusion supervisor protocol. Delegate to it exactly the delegation text the fusion_delegate tool returns — nothing else.`,
		`model: ${model.modelId}`,
		`effort: ${effort}`,
		"---",
		"",
		EXECUTOR_SYSTEM_PROMPT,
		"",
	].join("\n");
}

export function scoutAgentMarkdown(model: WorkerModelConfig): string {
	return [
		"---",
		"name: fusion-scout",
		`description: The Fusion scout: a read-only investigator for the Fusion supervisor protocol. Delegate to it exactly the questions the fusion_scout tool returns. Its tool allowlist is read-only by construction.`,
		`model: ${model.modelId}`,
		"tools: Read, Grep, Glob, WebFetch, WebSearch",
		"---",
		"",
		SCOUT_SYSTEM_PROMPT,
		"",
	].join("\n");
}

export async function writeClaudeAgents(workspace: string, model: WorkerModelConfig, scoutModel: WorkerModelConfig = model, executorEffort?: string): Promise<{ executor: string; scout: string }> {
	const directory = join(workspace, ".claude", "agents");
	await mkdir(directory, { recursive: true });
	const executor = join(directory, "fusion-executor.md");
	const scout = join(directory, "fusion-scout.md");
	await writeFile(executor, executorAgentMarkdown(model, executorEffort));
	await writeFile(scout, scoutAgentMarkdown(scoutModel));
	return { executor, scout };
}

/** The model a plugin-shipped agent file carries, read from the plugin's
 * own agents directory. Claude Code exports CLAUDE_PLUGIN_ROOT to the
 * plugin's stdio MCP servers, so its presence is the documented seam for
 * "this sidecar runs as the plugin" — and the marketplace manages that
 * directory, so a configured choice lands in workspace files instead. */
async function pluginShippedModel(file: string): Promise<string | undefined> {
	const root = process.env.CLAUDE_PLUGIN_ROOT;
	if (!root) return undefined;
	try {
		return (await readFile(join(root, "agents", file), "utf8")).match(/^model:\s*(.+)$/m)?.[1]?.trim();
	} catch {
		return undefined;
	}
}

/** Where the sidecar looks for the Claude Code agent definitions: the
 * plugin's own agents directory when Claude Code launched it as the plugin
 * (fresh plugin installs are not warned about an empty workspace), and
 * the workspace's .claude/agents files the installer and fusion_configure
 * write. An agent missing from every source is unavailable with
 * context-appropriate recovery advice. */
async function agentFacts(workspace: string): Promise<DoctorAgentFact[]> {
	const pluginRoot = process.env.CLAUDE_PLUGIN_ROOT;
	const present = async (path: string) => access(path).then(() => true, () => false);
	const check = async (id: string, file: string): Promise<DoctorAgentFact> => {
		const sources: string[] = [];
		if (pluginRoot && await present(join(pluginRoot, "agents", file))) sources.push(`the plugin's agents/${file} (fusion-claudecode:${id})`);
		if (await present(join(workspace, ".claude", "agents", file))) sources.push(`workspace .claude/agents/${file}`);
		if (sources.length > 0) return { id, state: "available", sources };
		return {
			id,
			state: "unavailable",
			differences: pluginRoot
				? [`${file} is missing from the plugin's agents directory and the workspace; reinstall the plugin (claude plugin update fusion-claudecode@fusion) or run fusion_configure to write workspace agent files`]
				: [`${file} is missing from .claude/agents; run fusion_configure to write it`],
		};
	};
	return Promise.all([check("fusion-executor", "fusion-executor.md"), check("fusion-scout", "fusion-scout.md")]);
}

async function claudeCliVersion(): Promise<string | undefined> {
	try {
		const { execFile } = await import("node:child_process");
		const { promisify } = await import("node:util");
		const { stdout } = await promisify(execFile)("claude", ["--version"], { timeout: 5000 });
		return stdout.trim() || undefined;
	} catch { return undefined; }
}
