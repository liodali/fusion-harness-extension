import { FusionController } from "./core/controller.ts";
import { createPiWorkerRuntime } from "./pi/worker-runtime.ts";
import type { WorkerCapabilities, WorkerHandle, WorkerRuntime } from "./core/worker.ts";
import { terminalExecutorStatus } from "./core/worker.ts";
import { piModelConfig, piWorkerUsage } from "./pi/worker-translation.ts";
import { translatePiRun } from "./pi/manifest-translation.ts";
import { stopFusionRun, STOPPED_RUN_REFUSAL, type StopFlights, type StopWorkerFlight } from "./pi/run-stop.ts";
import { describeStopWorker, readRunControlPolicy, type RunControlPolicy, type StopWorkerState } from "./core/run-control.ts";
import { ActiveClock, addActiveTime, type BudgetRole, createRunBudget, describeRunBudget, evaluateRunBudget, readRunBudget, type RunBudget, recordRoleUsage, remainingActiveMs } from "./core/budget.ts";
import { describeWaitStatus, piUiPromptWait, WaitClock, type WaitKind } from "./core/waiting.ts";
import { deriveRecoveryGuidance, describeRecoveryGuidance, isRecoveryOwed, resolveCommandEntry, resolveOperatorCommand, type RecoveryFacts, type RecoveryGuidance, type RecoveryToolNames } from "./core/guidance.ts";
import { buildDoctorReport, describeDoctorAuth, describeDoctorReport, type DoctorFacts, type DoctorModelFact } from "./core/doctor.ts";
import { loadedPackageIdentity } from "./version.ts";
import { readRunManifest, type RunManifest } from "./core/manifest.ts";
import type { WorkspaceLease } from "./workspace/ownership.ts";
import { inspectOwnershipStorage } from "./workspace/ownership.ts";
import type { FusionPhase } from "./core/workflow.ts";
import { scoutLimitError } from "./core/workflow.ts";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import {
	type Api,
	getSupportedThinkingLevels,
	type Model,
	type ModelThinkingLevel,
	type TextContent,
	type Usage,
} from "@earendil-works/pi-ai";
import {
	type AgentToolResult,
	type ExtensionAPI,
	type ExtensionContext,
	getAgentDir,
} from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import {
	createSessionExecutorBackend,
	type ExecutorBackend,
	type ExecutorEvent,
	type ExecutorHandle,
} from "./pi/executor-backend.ts";
import { snapshotWorkspace, snapshotWorkspaceAfter, workspaceDiffStat, workspaceEvidenceRefs, type GitExec } from "./workspace/evidence.ts";
import {
	MAX_SCOUT_TOOL_CALLS,
	MAX_SUPERVISOR_SCOUT_CALLS,
	RENDER_THROTTLE_MS,
	TOOL_STREAM_TAIL_LINES,
	TRANSCRIPT_TAIL_LINES,
} from "./limits.ts";
import { type DelegationAction, formatRunStats } from "./metrics.ts";
import {
	buildScoutPrompt,
	buildAmendmentMessage, buildSupervisorPrompt,
	MAX_FINAL_FIXES,
	MAX_REVISIONS,
	MAX_SCOUT_CALLS,
} from "./prompts.ts";
import {
	FUSION_OUTPUT_PRICE_THRESHOLD,
	formatPricedModelLabel,
	type FusionModelTier,
	getOutputPrice,
	isModelInTier,
} from "./pricing.ts";
import {
	appendProgressEntry,
	formatDuration,
	formatProgressTranscript,
	formatReasoningSize,
	MAX_PROGRESS_CHARS,
	summarizeToolResult,
	tailLines,
	truncateInline,
} from "./progress.ts";
import {
	filterModelsByQuery,
	isRecentModel,
	RECENT_MODEL_COHORT,
} from "./recent-models.ts";
import {
	type ExecutorReport,
	formatCompactReport,
} from "./report.ts";
import {
	type FusionRun,
	delegationKey,
	listRuns,
	newRunId,
	readStopMarker,
	runsDir,
	writeRun,
} from "./runs.ts";
import { selectScrollableOption, selectSearchableOption } from "./scrollable-select.ts";
import {
	defaultThinkingLevel,
	orderThinkingLevels,
	scoutDefaultThinkingLevel,
	smallTaskThinkingLevel,
	supportedThinkingLevel,
} from "./thinking.ts";
import { createThrottle } from "./throttle.ts";
import { normalizeTaskSize } from "./core/task-size.ts";
import { formatScoutResponse, parseScoutModelSetting, SCOUT_MODEL_PARAMETER_DESCRIPTION, scoutModelFor, type ScoutModelSetting } from "./core/scout.ts";
import {
	addUsage,
	aggregateAssistantUsage,
	createEmptyUsage,
	formatUsageSummary,
} from "./usage.ts";

const WIDGET_KEY = "fusion";

type ExecutorBackendKind = "session" | "durable";

interface FusionTimings {
	readyMs?: number;
	firstEventMs?: number;
	totalMs?: number;
}

interface FusionToolDetails {
	action: DelegationAction;
	revisions: number;
	executor: string;
	output: string;
	error?: string;
	usage?: Usage;
	timings?: FusionTimings;
	report?: ExecutorReport;
	diffStat?: string;
	transcript?: string;
}

interface FusionScoutDetails {
	answer: string;
	error?: string;
	usage?: Usage;
	transcript?: string;
}

interface FusionStopDetails {
	recap: string;
	stopped: boolean;
	abort: "delivered" | "failed" | "pending" | "skipped";
	workers?: FusionStopDetailsWorker[];
}

interface FusionStopDetailsWorker {
	role: "executor" | "scout";
	delivery: "requested" | "delivered" | "failed" | "unsupported" | "not-submitted";
	terminal?: "completed" | "error" | "cancelled";
	error?: string;
}

interface FusionState {
	modeEnabled: boolean;
	runActive: boolean;
	phase: FusionPhase;
	revisions: number;
	finalFixUsed: boolean;
	executed: boolean;
	delegating: boolean;
	settleNudges: number;
	task?: string;
	originalTask?: string;
	supervisorModel?: Model<Api>;
	executorModel?: Model<Api>;
	supervisorLabel?: string;
	executorLabel?: string;
	supervisorThinking: ThinkingLevel;
	executorThinking: ThinkingLevel;
	scoutThinking: ThinkingLevel;
	/** The scout's model: the executor's (default) or the supervisor's. */
	scoutModel: ScoutModelSetting;
	executorBrief?: string;
	executorBackend: ExecutorBackendKind;
	executorHandle?: ExecutorHandle;
	executorSessionBackend?: ExecutorBackendKind;
	executorSessionModel?: Model<Api>;
	executorSessionThinking?: ThinkingLevel;
	executorReady?: Promise<ExecutorHandle>;
	executorUsed: boolean;
	lastTimings?: FusionTimings;
	scoutCalls: number;
	scoutMs: number;
	scoutUsage: Usage;
	supervisorUsage: Usage;
	executorUsage: Usage;
	executorActivity?: string;
	scoutActivity?: string;
	/** Session-scoped stop for a stop that landed before any run record
	 * existed (the scout-only phase, where the record materializes at the
	 * first executor delegation). Gates further work in this session only. */
	sessionStop?: { at: string; reason?: string };
	executorOutput?: string;
	executorTranscript: string[];
	runId?: string;
	runStartedAt?: string;
	activeRun?: FusionRun;
	delegationStartedAt?: number;
	resumePending: boolean;
	amendmentPending?: boolean;
	supervisorScoutCalls?: number;
	/** Session-scoped run limits configured before any run record exists
	 * (scout-only phase, or /fusion-budget before a run). Copied into the
	 * run record when it materializes. */
	budgetPolicy?: RunControlPolicy;
	/** Session-scoped budget for scout-only work before a run record
	 * exists; merged into the run's budget when the record materializes. */
	sessionBudget?: RunBudget;
}

function modelLabel(model: Model<any>): string {
	return `${model.provider}/${model.id}`;
}

function priceText(model: Model<Api>): string {
	const price = getOutputPrice(model);
	return price === undefined ? "price unknown" : `$${price.toFixed(2)}/M output`;
}

function describeExecutorTool(toolName: string, args: unknown): string {
	if (args && typeof args === "object") {
		const record = args as Record<string, unknown>;
		for (const key of ["file_path", "path", "command", "pattern", "query"]) {
			const value = record[key];
			if (typeof value === "string" && value.trim().length > 0) {
				return `${toolName} ${truncateInline(value)}`;
			}
		}
	}
	return toolName;
}

function collectModels(ctx: ExtensionContext): Model<Api>[] {
	const models =
		ctx.scopedModels.length > 0 ? ctx.scopedModels.map((scoped) => scoped.model) : ctx.modelRegistry.getAvailable();
	const seen = new Set<string>();
	const unique: Model<Api>[] = [];
	for (const model of models) {
		const label = modelLabel(model);
		if (seen.has(label)) continue;
		seen.add(label);
		unique.push(model);
	}
	unique.sort((a, b) => modelLabel(a).localeCompare(modelLabel(b)));
	return unique;
}

export default function (pi: ExtensionAPI) {
	// Live abort operations started by fusion_stop, keyed by run id. Held in
	// memory only: after a restart this map is empty, so a persisted "pending"
	// stop marker is retried rather than treated as a running abort.
	const stopFlights: StopFlights = new Map();
	const state: FusionState = {
		modeEnabled: false,
		runActive: false,
		phase: "idle",
		revisions: 0,
		finalFixUsed: false,
		executed: false,
		delegating: false,
		settleNudges: 0,
		supervisorThinking: "off",
		executorThinking: "off",
		scoutThinking: "off",
		scoutModel: "executor",
		executorUsed: false,
		scoutCalls: 0,
		scoutMs: 0,
		scoutUsage: createEmptyUsage(),
		supervisorUsage: createEmptyUsage(),
		executorUsage: createEmptyUsage(),
		executorTranscript: [],
		executorBackend: "session",
		resumePending: false,
	};

	const sessionBackend = createSessionExecutorBackend();
	// Deterministic request keys keep durable reattach and follow-up result caching
	// stable across restarts; timestamped run ids match the legacy manifest format.
	const controller = new FusionController(state, {
		now: () => Date.now(),
		newRunId,
		newRequestId: delegationKey,
	});

	// R2 run time and cost policies. The clock and timer are process-local:
	// only accumulated durations persist (on the run record), so downtime
	// never counts as active execution and a restart cannot reset budgets.
	let budgetClock: ActiveClock | undefined;
	let budgetTimer: ReturnType<typeof setTimeout> | undefined;
	let budgetTimerContext: ExtensionContext | undefined;
	/** Which roles this harness observes: Pi sees all three. Stated in every
	 * budget display; the unobservable ones never feed the checks. */
	const budgetObservableRoles: readonly BudgetRole[] = ["supervisor", "executor", "scout"];
	/** The active policy: once a run record exists, its persisted policy is
	 * authoritative (clearing it mid-run unblocks that run); the
	 * session-scoped pre-run policy applies only to runs without one yet. */
	const budgetPolicy = (): RunControlPolicy | undefined => (state.activeRun !== undefined ? state.activeRun.policy : state.budgetPolicy);
	/** The live budget record: the run's persisted one when a record exists,
	 * otherwise the session-scoped budget for scout-only work — created on
	 * first use so nothing observed before the first executor delegation
	 * (scout cost, missing readings, elapsed time) is dropped. */
	const budgetConsumed = (): RunBudget => {
		if (state.activeRun !== undefined) {
			if (!state.activeRun.budget) state.activeRun.budget = createRunBudget();
			return state.activeRun.budget;
		}
		if (!state.sessionBudget) state.sessionBudget = createRunBudget();
		return state.sessionBudget;
	};
	function evaluateBudget(): ReturnType<typeof evaluateRunBudget> {
		return evaluateRunBudget(budgetPolicy(), budgetConsumed(), { observableRoles: budgetObservableRoles });
	}
	/** The admission refusal for a budget-blocked run, or undefined when the
	 * submission may proceed. Resume stays exempt from the budget gate like
	 * the stop gate: reattaching to the original submission is recovery, not
	 * new work. An unknown-budget block is lifted for exactly one admission
	 * by the user's explicit continue. Only the gate that actually admits
	 * (the submission gate, after all setup) consumes the waiver — earlier
	 * advisory checks must not burn it before the real submission. */
	async function budgetRefusal(isResume: boolean, consumeWaiver = false): Promise<string | undefined> {
		if (isResume) return undefined;
		const decision = evaluateBudget();
		// A waived decision grants the admission; the consuming gate burns the
		// one-shot waiver before it passes, so the block returns next time.
		if (decision.waived) {
			if (!consumeWaiver) return undefined;
			budgetConsumed().unknownWaiver = false;
			await persistBudget();
			return undefined;
		}
		if (decision.admit) return undefined;
		return decision.reason;
	}
	/** Persist the consumed budget with its run record; a run without a
	 * record (scout-only phase) has nothing to persist yet. */
	function persistBudget(): Promise<void> {
		return state.activeRun ? persistRun() : Promise.resolve();
	}
	/** Record one turn's usage and active time, then surface an exhausted
	 * budget. Usage arrives at turn settlement only, so a spend limit
	 * crossing is detected between turns — in-flight spend can exceed the
	 * threshold, and the wording never claims otherwise. */
	function recordBudgetTurn(role: BudgetRole, usage: Usage | undefined, provider: string | undefined, activeMs: number | undefined): void {
		const budget = budgetConsumed();
		recordRoleUsage(budget, {
			role,
			usage: usage ? piWorkerUsage(usage) : undefined,
			...(provider ? { provider } : {}),
		});
		if (activeMs !== undefined) addActiveTime(budget, activeMs);
		void persistBudget();
	}
	/** Commit the turn's active clock and return the elapsed active ms for
	 * the caller to record exactly once. Idempotent; adds nothing itself. */
	function commitBudgetClock(): number | undefined {
		const clock = budgetClock;
		budgetClock = undefined;
		if (!clock) return undefined;
		return clock.stop();
	}
	/** The mid-turn policy stop for a reached active-time limit (shared by
	 * the timer and the rearm-on-resume bound check). Only a live worker
	 * turn can be stopped by the policy: an executor delegation or the
	 * session's live scout (a scout-only phase has no run record yet). */
	function firePolicyTimeStop(ctx: ExtensionContext): void {
		if (state.activeRun?.stopped || state.sessionStop) return;
		if (!state.activeRun && activeScoutAgent === undefined && !state.delegating) return;
		void stopCurrentRun(ctx, `Fusion policy stop: the run's active time limit of ${formatDuration(budgetPolicy()?.activeTimeLimitMs ?? 0)} was reached (observed accounting; the in-flight turn may spend slightly beyond it).`, "policy").then((outcome) => {
			appendExecutorProgress(`[stop] ${outcome.text.split("\n")[0]}`);
			updateWidget(ctx);
		}).catch(() => {});
	}
	/** Arm the bounded active-time timer for a turn about to run. When the
	 * remaining budget elapses mid-turn, cancellation is requested through
	 * the R1 stop path with a policy reason — never by polling. The bound
	 * subtracts the live clock's active time, so a clock paused by a
	 * confirmed wait (R3) rearms on resume instead of firing while the
	 * worker is not executing. */
	function armBudgetTimer(ctx: ExtensionContext): void {
		disarmBudgetTimer();
		const remaining = remainingActiveMs(budgetPolicy(), budgetConsumed());
		if (remaining === undefined) return;
		const bound = remaining - (budgetClock?.active() ?? 0);
		if (bound <= 0) { firePolicyTimeStop(ctx); return; }
		budgetTimerContext = ctx;
		budgetTimer = setTimeout(() => {
			budgetTimer = undefined;
			const timerCtx = budgetTimerContext;
			if (state.activeRun?.stopped || !timerCtx) return;
			firePolicyTimeStop(timerCtx);
		}, bound);
	}
	function disarmBudgetTimer(): void {
		if (budgetTimer !== undefined) { clearTimeout(budgetTimer); budgetTimer = undefined; }
		// The context survives the disarm: a confirmed wait's resume (R3)
		// rearms the timer with the context that armed the turn.
	}
	// R3 waiting and blocked states. The supervisor session's blocking UI
	// prompts (permission confirms, questions, inputs — its own dialogs or
	// another extension's) are the native user-input waits this host
	// exposes while a run is active. They are display state only: a
	// supervisor dialog does not block the executor's turn (the child runs
	// independently), so it must never pause the worker's active clock or
	// the bounded time-limit timer — doing that would let the executor run
	// past its limit undetected. Executor-child waits and executor
	// questions are not observable on this host (executor sessions run
	// without host permission gates and have no UI); status says so instead
	// of guessing.
	const runWaitClock = new WaitClock(undefined);
	/** The run's waiting/blocked presentation line, or undefined when the
	 * run is not active or nothing needs attention. */
	function runWaitLine(): string | undefined {
		if (!state.runActive) return undefined;
		const status = runWaitClock.status();
		if (!status.wait && !status.stale) return undefined;
		const activity = state.executorActivity;
		return describeWaitStatus({
			worker: "Run",
			observation: status.wait ? status.wait.kind === "permission" ? "waiting-permission" : status.wait.kind === "user" ? "waiting-user" : "unknown" : "implementing",
			...(activity ? { lastActivity: activity } : {}),
			activeMs: budgetClock?.active(),
			waitingMs: status.waitingMs,
			...(status.wait ? { wait: status.wait } : {}),
			stale: status.stale,
		});
	}
	/** Dispose the run's wait observation with the run: stale waits from a
	 * finished run never leak into the next one. */
	function clearRunWait(): void {
		runWaitClock.reset();
	}

	// R4 guided recovery. One derivation feeds every Pi surface (widget,
	// /fusion-status, the stop recap): the recommended action comes from the
	// shared facts — ownership, the retained request identity, terminal
	// proof, the stop state, and the backend's real capabilities — never
	// from per-surface ad-hoc strings. The operator resolution command is
	// only ever displayed (exact quoting, install-form-aware entry); running
	// it, and confirming the worker stopped, is the operator's action.
	const RESOLVE_ENTRY = resolveCommandEntry(import.meta.url);
	/** The workspace the recovery command names, warmed once for the sync
	 * widget path; empty string marks an unavailable canonicalization. */
	let recoveryWorkspace: string | undefined;
	function recoveryWorkspaceReady(): string | undefined {
		return recoveryWorkspace || undefined;
	}
	/** The active backend's reattachment-relevant capabilities, mirroring
	 * PI_DURABLE_CAPABILITIES / PI_SESSION_CAPABILITIES without loading the
	 * Durable chain (a session-only install must not import it). */
	function piBackendCaps(backend: string | undefined): RecoveryFacts["capabilities"] {
		if (backend === "durable") return { activeTurnReattach: true, durableExecution: true };
		if (backend === "session") return { activeTurnReattach: false, durableExecution: false };
		return undefined;
	}
	/** A retained record's facts: the persisted capabilities and pending
	 * identity decide the route after a restart, when no live controller
	 * state exists in this process. */
	function piRecordFacts(record: RunManifest): RecoveryFacts {
		return {
			ownership: "own",
			pending: record.pending,
			terminal: record.recovery === "settled" ? "none" : "unprovable",
			capabilities: { activeTurnReattach: record.capabilities.activeTurnReattach, durableExecution: record.capabilities.durableExecution },
			retainedSettled: record.recovery === "settled",
			executed: record.state.executed,
		};
	}
	/** The full capability set the stop path plans from, with the
	 * reattachment facts the shared recovery derivation reads: a durable
	 * turn reattaches, a session turn cannot. Mirrors
	 * PI_DURABLE_CAPABILITIES / PI_SESSION_CAPABILITIES without loading the
	 * Durable chain. */
	function piStopCapabilities(backend: string | undefined): WorkerCapabilities {
		if (backend === "durable") return { transcriptReopen: true, activeTurnReattach: true, durableExecution: true, idempotentSubmission: false, workerAbort: true, workerEvents: true, readOnlyScout: true, exactScoutToolLimit: true };
		if (backend === "session") return { transcriptReopen: true, activeTurnReattach: false, durableExecution: false, idempotentSubmission: false, workerAbort: true, workerEvents: true, readOnlyScout: true, exactScoutToolLimit: false };
		return { transcriptReopen: false, activeTurnReattach: false, durableExecution: false, idempotentSubmission: false, workerAbort: false, workerEvents: false, readOnlyScout: false, exactScoutToolLimit: false };
	}
	/** The run's stop-marker facts as the shared derivation reads them: a
	 * proven per-worker terminal outcome confirms termination; delivery
	 * alone never does. */
	function piStopFacts(): RecoveryFacts["stop"] {
		const marker = state.activeRun?.stopped;
		if (!marker) return undefined;
		const executor = marker.workers?.find((worker) => worker.role === "executor");
		return { kind: marker.kind, confirmed: executor?.terminal !== undefined, ...(executor?.terminal ? { terminal: executor.terminal } : {}) };
	}
	function piRecoveryFacts(record?: RunManifest): RecoveryFacts {
		const run = state.activeRun;
		if (run) {
			return {
				ownership: "own",
				pending: controller.pending,
				stop: piStopFacts(),
				// The outstanding durable submission's outcome is not provable
				// inside this session; the reattach capability, not an
				// in-session record, decides the route (this host has no
				// recorded-result or completion-notification surface for an
				// uncertain executor turn).
				terminal: controller.uncertain ? "unprovable" : "none",
				capabilities: piBackendCaps(state.executorSessionBackend ?? state.executorBackend),
				inFlight: !!state.delegating,
				executed: !!state.executed,
			};
		}
		const lease = workspaceLease?.manifest;
		if (lease) return piRecordFacts(lease);
		if (record) return piRecordFacts(record);
		return { ownership: "none", terminal: "none" };
	}
	function piRecoveryTools(guidance: RecoveryGuidance, runId: string | undefined, workspace: string | undefined): RecoveryToolNames {
		return {
			resume: "/fusion-resume",
			delegate: "fusion_delegate",
			reset: "/fusion-clean",
			startRun: "/fusion <task>",
			resolveCommand: workspace
				? resolveOperatorCommand({ entry: RESOLVE_ENTRY, workspace, runId, requestId: guidance.pending?.requestId })
				: "/fusion-resolve",
		};
	}
	type PiRecoveryView = { guidance: RecoveryGuidance; line: string };
	function piRecoveryView(record?: RunManifest): PiRecoveryView {
		const guidance = deriveRecoveryGuidance(piRecoveryFacts(record));
		return { guidance, line: describeRecoveryGuidance(guidance, piRecoveryTools(guidance, state.activeRun?.runId ?? record?.runId, recoveryWorkspaceReady())) };
	}
	/** A record this session does not own: recover in its owning session,
	 * with explicit operator resolution documented as the fallback. */
	function piForeignRecovery(record: RunManifest): PiRecoveryView {
		const guidance = deriveRecoveryGuidance({
			ownership: "foreign",
			owner: record.owner,
			pending: record.pending,
			terminal: record.recovery === "settled" ? "none" : "unprovable",
			capabilities: { activeTurnReattach: record.capabilities.activeTurnReattach, durableExecution: record.capabilities.durableExecution },
		});
		return { guidance, line: describeRecoveryGuidance(guidance, piRecoveryTools(guidance, record.runId, recoveryWorkspaceReady())) };
	}
	let loadDurablePromise: Promise<ExecutorBackend | undefined> | undefined;
	let durableUnavailable: string | undefined;

	function loadDurableBackend(): Promise<ExecutorBackend | undefined> {
		loadDurablePromise ??= import("./pi/durable/backend.ts")
			.then((module) => module.createDurableExecutorBackend())
			.catch((error: unknown) => {
				durableUnavailable = error instanceof Error ? error.message : String(error);
				return undefined;
			});
		return loadDurablePromise;
	}

	async function activeBackend(): Promise<ExecutorBackend> {
		if (state.executorBackend === "session") {
			return sessionBackend;
		}
		const durable = await loadDurableBackend();
		if (durable === undefined) {
			throw new Error(`Pi Durable backend unavailable: ${durableUnavailable}`);
		}
		return durable;
	}

	const executorLabel = (): string =>
		state.executorLabel ?? (state.executorModel ? modelLabel(state.executorModel) : "unconfigured");

	const appendExecutorProgress = (entry: string): void => {
		state.executorTranscript = appendProgressEntry(state.executorTranscript, entry);
	};

	const executorProgressText = (): string => {
		const transcript = formatProgressTranscript(state.executorTranscript, state.executorOutput);
		const header = `Fusion executor: ${state.executorActivity ?? "working"}`;
		return transcript ? `${header}\n\n${transcript}` : header;
	};

	let runWrites: Promise<void> = Promise.resolve();
	let workspaceLease: WorkspaceLease | undefined;
	// The active delegation's adopted worker: the stop path must cancel the
	// turn's own signal (the runtime's pre-submission checks), not only the
	// native executor handle.
	let activeWorker: { runtime: WorkerRuntime; worker: WorkerHandle } | undefined;
	let lastWorkerResult: RunManifest["lastResult"];
	const registry = async () => (await import("./workspace/ownership.ts")).openWorkspaceRegistry();
	const canonical = async (cwd: string) => (await import("./workspace/ownership.ts")).canonicalWorkspace(cwd);
	async function claimWorkspace(ctx: ExtensionContext, run: FusionRun, allowUnavailableForResolution = false): Promise<void> {
		if (workspaceLease?.manifest.runId === run.runId) return;
		if (workspaceLease) { await workspaceLease.release(); workspaceLease = undefined; }
		const workspace = await canonical(ctx.cwd);
		const store = await registry();
		const existing = await store.inspect(workspace);
		if (existing && (existing.manifest.runId !== run.runId || existing.manifest.owner.harness !== "pi" || existing.manifest.owner.workspace !== workspace)) throw new Error(`Another Fusion run owns this workspace (run ${existing.manifest.runId}, owner ${existing.manifest.owner.harness}:${existing.manifest.owner.supervisorId}). Reconcile or explicitly resolve it first. ${piForeignRecovery(existing.manifest).line}`);
		const currentOwner = existing?.manifest.owner ?? { harness: "pi", supervisorId: ctx.sessionManager.getSessionId(), workspace };
		const backend = (run.backend ?? state.executorBackend) === "durable" ? await loadDurableBackend() : sessionBackend;
		if (!backend && !allowUnavailableForResolution) throw new Error("Pi Durable backend is unavailable.");
		let initial: RunManifest;
		if (existing) initial = existing.manifest;
		else if (run.manifest) initial = readRunManifest(run.manifest, { harness: "pi", workspace });
		else initial = translatePiRun({ ...run, cwd: workspace }, currentOwner, backend?.capabilities ?? { transcriptReopen: false, activeTurnReattach: false, durableExecution: false, idempotentSubmission: false, readOnlyScout: false, exactScoutToolLimit: false, workerAbort: false, workerEvents: false });
		workspaceLease = await store.claim(initial, existing?.token);
		lastWorkerResult = initial.lastResult;
		run.manifest = initial;
		if (existing) { run.pending = initial.pending; run.revisions = initial.state.revisions; run.finalFixUsed = initial.state.finalFixUsed; }
	}
	const persistRunCritical = async (): Promise<void> => {
		if (!state.activeRun) return;
		const metrics = state.activeRun.metrics;
		if (metrics) {
			metrics.supervisorUsage = state.supervisorUsage;
			metrics.scout = {
				calls: state.scoutCalls,
				ms: state.scoutMs,
				usage: state.scoutUsage,
			};
		}
		const snapshot = structuredClone(state.activeRun);
		const lease = workspaceLease;
		if (lease?.manifest.runId === snapshot.runId) {
			const pending = controller.pending;
			if (pending?.action === "resume") throw new Error("Invalid Pi pending action.");
			const prior = lease.manifest;
			// The shared manifest outlives the native run file: carry the live
			// stop marker into its Pi legacy record so recovery keeps the
			// stopped-work guard even when the native file is missing or stale.
			// A marker is monotone — a snapshot without one never drops a
			// persisted marker.
			const legacy = prior.adapterData?.legacyPi as FusionRun | undefined;
			const stopped = snapshot.stopped ?? readStopMarker(legacy?.stopped);
			// Policy and consumed budgets ride the legacy record the same way:
			// restart cannot reset spent budgets even when the native file is
			// missing or stale. Fail-closed readers keep a malformed record
			// engaged instead of silently lifting a limit.
			snapshot.manifest = readRunManifest({ ...prior,
				state: { runActive: state.runActive, phase: state.phase, task: state.task, originalTask: state.originalTask, executorBrief: state.executorBrief,
					revisions: state.revisions, finalFixUsed: state.finalFixUsed, executed: state.executed, delegating: !!pending && state.delegating,
					resumePending: state.resumePending, scoutCalls: state.scoutCalls, supervisorScoutCalls: state.supervisorScoutCalls ?? 0, settleNudges: state.settleNudges, amendmentPending: state.amendmentPending ?? false },
				worker: (state.executorHandle?.resumeRef() ? { owner: prior.owner, runtime: state.executorSessionBackend ?? state.executorBackend, id: state.executorHandle.resumeRef()! } : prior.worker),
				pending, recovery: pending ? "pending" : controller.uncertain ? "manual" : snapshot.status === "done" || snapshot.status === "failed" ? "settled" : "manual", lastResult: lastWorkerResult,
				...(legacy !== undefined ? { adapterData: { ...prior.adapterData, legacyPi: { ...legacy,
					...(stopped !== undefined ? { stopped } : {}),
					...(snapshot.policy !== undefined || legacy.policy !== undefined ? { policy: snapshot.policy ?? legacy.policy } : {}),
					...(snapshot.budget !== undefined || legacy.budget !== undefined ? { budget: snapshot.budget ?? legacy.budget } : {}),
				} } } : {}),
			}, { harness: "pi", workspace: prior.owner.workspace });
			state.activeRun.manifest = snapshot.manifest;
		}
		const write = runWrites.then(async () => {
			if (snapshot.manifest && lease) await lease.save(snapshot.manifest);
			await writeRun(runsDir(getAgentDir()), snapshot);
		});
		runWrites = write.catch(() => {});
		await write;
	};
	const persistRun = async (): Promise<void> => { try { await persistRunCritical(); } catch {} };

	const recoveryInitialization = new Map<string, Promise<void>>();
	let resolvingRun = false;
	let changingMode = false;
	function initializeRecovery(cwd: string): Promise<void> {
		let pending = recoveryInitialization.get(cwd);
		if (!pending) {
			// Listing a run does not establish ownership. A different Pi process
			// may still be executing it; never rewrite its status during discovery.
			pending = Promise.resolve();
			recoveryInitialization.set(cwd, pending);
		}
		return pending;
	}
	async function unresolvedRuns(cwd: string, excludeRunId?: string): Promise<FusionRun[]> {
		await initializeRecovery(cwd);
		const store = await registry();
		const candidates = (await listRuns(runsDir(getAgentDir()), cwd)).filter((run) => (run.status === "running" || run.status === "interrupted") && run.runId !== excludeRunId).map((run) => run.status === "running" ? { ...run, status: "interrupted" as const } : run);
		const unresolved: FusionRun[] = [];
		const workspace = await canonical(cwd);
		for (const run of candidates) {
			const archived = await store.archived(run.runId);
			const proven = archived?.owner.harness === "pi" && archived.owner.workspace === workspace && archived.recovery === "settled" &&
				(!run.pending || archived.lastResult?.requestId === run.pending.requestId || archived.operatorResolution?.pending?.requestId === run.pending.requestId);
			if (!proven) unresolved.push(run);
		}
		// A shared write can succeed immediately before the legacy file write fails.
		// Recover the same run from the authoritative shared record without writing
		// or submitting anything merely because the native file is absent or stale.
		const owned = await store.inspect(workspace);
		const saved = owned?.manifest;
		if (saved && saved.owner.harness === "pi" && saved.owner.workspace === workspace && saved.recovery !== "settled" && saved.runId !== excludeRunId) {
			const index = unresolved.findIndex((run) => run.runId === saved.runId);
			const sharedLegacy = saved.adapterData?.legacyPi as FusionRun | undefined;
			const legacy = index >= 0 ? unresolved[index] : sharedLegacy;
			if (!legacy || legacy.runId !== saved.runId || !legacy.executor || !legacy.results || typeof legacy.results !== "object") throw new Error("Shared Pi recovery metadata is incomplete; inspect the workspace and resolve ownership manually.");
			// The shared manifest is authoritative for the stop marker: a stale
			// or missing native file must not lose the stopped-work guard. The
			// same authority applies to the run's policy and consumed budgets:
			// restart cannot reset them, and a malformed record keeps the
			// limits engaged (fail-closed readers throw before any admission).
			const stopped = (sharedLegacy?.runId === saved.runId ? readStopMarker(sharedLegacy.stopped) : undefined) ?? readStopMarker(legacy.stopped);
			const savedPolicy = sharedLegacy?.runId === saved.runId ? readRunControlPolicy(sharedLegacy?.policy) : undefined;
			const savedBudget = sharedLegacy?.runId === saved.runId ? readRunBudget(sharedLegacy?.budget) : undefined;
			const run: FusionRun = { ...structuredClone(legacy), cwd, status: "interrupted", manifest: saved,
				task: saved.state.task ?? legacy.task, originalTask: saved.state.originalTask, brief: saved.state.executorBrief ?? legacy.brief,
				revisions: saved.state.revisions, finalFixUsed: saved.state.finalFixUsed, pending: saved.pending,
				...(stopped !== undefined ? { stopped } : {}),
				...(savedPolicy !== undefined ? { policy: savedPolicy } : {}),
				...(savedBudget !== undefined ? { budget: savedBudget } : {}) };
			if (saved.worker?.runtime === "session") { run.backend = "session"; run.sessionFile = saved.worker.id; }
			if (saved.worker?.runtime === "durable") {
				const id = Number(saved.worker.id);
				if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Invalid shared Pi Durable reference; inspect the workspace manually.");
				run.backend = "durable"; run.conversationId = id;
			}
			if (index >= 0) unresolved[index] = run;
			else unresolved.push(run);
		}
		return unresolved;
	}

	function budgetWidgetLine(): string {
		const policy = budgetPolicy();
		const budget = budgetConsumed();
		if (!policy) return `Budget: unlimited | active ${formatDuration(budget?.activeMs ?? 0)}`;
		const decision = evaluateBudget();
		const limits: string[] = [];
		if (policy.activeTimeLimitMs !== undefined) limits.push(`time ${formatDuration(budget?.activeMs ?? 0)}/${formatDuration(policy.activeTimeLimitMs)}`);
		if (policy.observedCostLimit !== undefined) {
			const roles = budgetObservableRoles;
			const cost = roles.reduce((sum, role) => sum + (budget?.roles[role]?.cost ?? 0), 0);
			limits.push(`spend $${cost.toFixed(2)}/$${policy.observedCostLimit}`);
		}
		for (const [provider, ceiling] of Object.entries(policy.providerTokenCeilings ?? {})) {
			const used = budget?.providers?.[provider]?.totalTokens ?? 0;
			limits.push(`tokens ${provider} ${used.toLocaleString("en-US")}/${ceiling.toLocaleString("en-US")}`);
		}
		return `Budget: ${decision.status}${limits.length ? ` | ${limits.join(" | ")}` : ""}`;
	}

	function updateWidget(ctx: ExtensionContext): void {
		if (!state.runActive && !state.modeEnabled) {
			ctx.ui.setWidget(WIDGET_KEY, undefined);
			return;
		}
		const elapsed =
			state.delegationStartedAt !== undefined
				? ` (${formatDuration(Date.now() - state.delegationStartedAt)})`
				: "";
		const waitLine = runWaitLine();
		// R4: the workspace the recovery command names, warmed once for this
		// sync display path; the next render carries the exact command.
		if (recoveryWorkspace === undefined) {
			void canonical(ctx.cwd).then((ws) => { recoveryWorkspace = ws; updateWidget(ctx); }).catch(() => { recoveryWorkspace = ""; });
		}
		const recoveryView = recoveryWorkspaceReady() !== undefined ? piRecoveryView() : undefined;
		ctx.ui.setWidget(WIDGET_KEY, [
			`Fusion: ${state.phase}`,
			`Supervisor: ${state.supervisorLabel ?? "-"} (thinking ${state.supervisorThinking})`,
			`  Usage: ${formatUsageSummary(state.supervisorUsage)}`,
			`Executor: ${state.executorLabel ?? "-"} (thinking ${state.executorThinking})`,
			`  Usage: ${formatUsageSummary(state.executorUsage)}`,
			`Activity: ${state.executorActivity ?? "-"}${elapsed}`,
			...(waitLine ? [waitLine] : []),
			...(recoveryView && (isRecoveryOwed(recoveryView.guidance.action) || piStopFacts()) ? [recoveryView.line] : []),
			`Revisions: ${state.revisions}/${MAX_REVISIONS}`,
			`Final fix: ${state.finalFixUsed ? 1 : 0}/${MAX_FINAL_FIXES}`,
			`Scout: ${state.scoutCalls}/${MAX_SCOUT_CALLS} calls, ${formatUsageSummary(state.scoutUsage)} (thinking ${state.scoutThinking})`,
			budgetWidgetLine(),
		]);
	}

	function setPhase(ctx: ExtensionContext, phase: FusionPhase): void {
		controller.setPhase(phase);
		updateWidget(ctx);
	}

	const FUSION_TOOL_NAMES = ["fusion_delegate", "fusion_scout"];

	function syncFusionTools(): void {
		const active = pi.getActiveTools();
		const next = active.filter((name) => !FUSION_TOOL_NAMES.includes(name));
		if (state.runActive || state.modeEnabled) {
			next.push(...FUSION_TOOL_NAMES);
		}
		const nextSet = new Set(next);
		const changed =
			next.length !== active.length || active.some((name) => !nextSet.has(name));
		if (changed) {
			pi.setActiveTools(next);
		}
	}

	function executorConfigMatches(): boolean {
		return (
			state.executorSessionModel !== undefined &&
			state.executorSessionModel === state.executorModel &&
			state.executorSessionThinking === state.executorThinking &&
			state.executorSessionBackend === state.executorBackend
		);
	}

	function disposeExecutor(): void {
		const handle = state.executorHandle;
		const ready = state.executorReady;
		state.executorHandle = undefined;
		state.executorSessionBackend = undefined;
		state.executorSessionModel = undefined;
		state.executorSessionThinking = undefined;
		state.executorReady = undefined;
		state.executorUsed = false;
		state.executorActivity = undefined;
		state.executorOutput = undefined;
		try {
			handle?.dispose();
		} catch {}
		void ready?.then(
			(pending) => {
				if (pending !== handle) {
					try {
						pending.dispose();
					} catch {}
				}
			},
			() => {},
		);
	}

	function launchExecutor(ctx: ExtensionContext): void {
		const model = state.executorModel;
		if (!model) return;
		// The executor session's thinking level is validated here: the host
		// session constructor would clamp an unsupported level (GPT-6.2 has no
		// `off`) silently, hiding the mismatch from the operator and the
		// status report.
		const thinking = supportedThinkingLevel(state.executorThinking, getSupportedThinkingLevels(model));
		const cwd = ctx.cwd;
		state.executorSessionBackend = state.executorBackend;
		state.executorSessionModel = model;
		state.executorSessionThinking = thinking;
		const ready = activeBackend().then((selected) =>
			selected.createExecutor({ cwd, model, thinking }),
		);
		state.executorReady = ready;
		void ready.then(
			(handle) => {
				if (state.executorReady === ready) {
					state.executorHandle = handle;
					state.executorUsed = false;
				} else {
					try {
						handle.dispose();
					} catch {}
				}
			},
			() => {
				if (state.executorReady === ready) {
					state.executorReady = undefined;
					state.executorSessionBackend = undefined;
					state.executorSessionModel = undefined;
					state.executorSessionThinking = undefined;
				}
			},
		);
	}

	function warmExecutor(ctx: ExtensionContext): void {
		if (!state.executorModel) {
			disposeExecutor();
			return;
		}
		if (state.executorUsed || !executorConfigMatches()) {
			disposeExecutor();
		}
		// Durable recovery can start persisted work; acquire workspace ownership first.
		if (state.executorBackend === "durable") return;
		if (!state.executorReady && !state.executorHandle) {
			launchExecutor(ctx);
		}
	}

	function touchedPath(args: unknown): string | undefined {
		if (args && typeof args === "object") {
			const record = args as Record<string, unknown>;
			for (const key of ["path", "file_path"]) {
				const value = record[key];
				if (typeof value === "string" && value.trim().length > 0) {
					return value;
				}
			}
		}
		return undefined;
	}

	const gitExec: GitExec = (args, options) => pi.exec("git", args, options);

	function startRun(ctx: ExtensionContext, task: string): void {
		warmExecutor(ctx);
		state.executorActivity = undefined;
		state.executorOutput = undefined;
		// A new run clears a session-scoped scout-only stop: the stop belonged
		// to a phase without any record, and the new run starts clean. The
		// session budget clears with it: pre-start scouting belonged to the
		// previous phase (scout-call budgeting resets the same way), and a
		// stale unknown reading must never gate the new task's first scout.
		state.sessionStop = undefined;
		state.sessionBudget = undefined;
		controller.start(task);
		syncFusionTools();
		state.supervisorUsage = createEmptyUsage();
		state.executorUsage = createEmptyUsage();
		state.executorTranscript = [];
		state.scoutMs = 0;
		state.scoutUsage = createEmptyUsage();
		state.runStartedAt = new Date().toISOString();
		setPhase(ctx, "planning");
	}

	async function selectModel(
		ctx: ExtensionContext,
		title: string,
		tier: FusionModelTier,
		preferredLabel?: string,
		current?: Model<Api>,
		currentThinking?: ThinkingLevel,
	): Promise<Model<Api> | undefined> {
		const tierModels = collectModels(ctx).filter(
			(model) => isRecentModel(model) && isModelInTier(model, tier),
		);
		if (tierModels.length === 0) {
			ctx.ui.notify(
				tier === "supervisor"
					? `No authenticated recent supervisor models (${RECENT_MODEL_COHORT}) have output pricing at or above $${FUSION_OUTPUT_PRICE_THRESHOLD}/M.`
					: `No authenticated recent executor models (${RECENT_MODEL_COHORT}) have output pricing at or below $${FUSION_OUTPUT_PRICE_THRESHOLD}/M.`,
				"error",
			);
			return undefined;
		}
		const orderedModels = [...tierModels];
		if (preferredLabel) {
			const index = orderedModels.findIndex((model) => modelLabel(model) === preferredLabel);
			if (index > 0) {
				orderedModels.unshift(orderedModels.splice(index, 1)[0]);
			}
		}
		if (current) {
			const index = orderedModels.findIndex((model) => modelLabel(model) === modelLabel(current));
			if (index > 0) {
				orderedModels.unshift(orderedModels.splice(index, 1)[0]);
			}
		}
		const labelFor = (model: Model<Api>): string =>
			current && modelLabel(model) === modelLabel(current)
				? `${formatPricedModelLabel(model)} (current)`
				: formatPricedModelLabel(model);
		const byOption = new Map<string, Model<Api>>();
		for (const model of orderedModels) {
			byOption.set(labelFor(model), model);
		}
		const pickerTitle = current
			? `${title} — current: ${modelLabel(current)} (thinking ${currentThinking ?? "off"})`
			: title;
		const choice = await selectSearchableOption(
			ctx,
			pickerTitle,
			(query) => filterModelsByQuery(orderedModels, query).map(labelFor),
			{ placeholder: "Type to search provider, model name, or ID" },
		);
		return choice === undefined ? undefined : byOption.get(choice);
	}

	async function askSkipOrChange(
		ctx: ExtensionContext,
		role: "supervisor" | "executor",
		skipLabel: string,
	): Promise<"skip" | "change" | undefined> {
		const choice = await selectScrollableOption(ctx, `Fusion ${role} model`, [
			skipLabel,
			"Change model",
		]);
		if (choice === undefined) return undefined;
		return choice === skipLabel ? "skip" : "change";
	}

	/** Apply the supervisor's thinking level to the live session. The host's
	 * `setThinkingLevel` clamps unsupported levels silently, which would hide
	 * a mismatch (GPT-6.2 cannot run `off`), so Fusion validates first: an
	 * unsupported level clamps to the closest supported one, the operator is
	 * told, and the effective level is returned so the stored state keeps the
	 * level actually in effect. */
	function applySupervisorThinking(ctx: ExtensionContext, model: Model<Api> | undefined, level: ThinkingLevel): ThinkingLevel {
		if (!model) {
			pi.setThinkingLevel(level);
			return level;
		}
		const effective = supportedThinkingLevel(level, getSupportedThinkingLevels(model));
		if (effective !== level) {
			ctx.ui.notify(
				`Fusion supervisor: thinking ${level} is not supported by ${modelLabel(model)}; using ${effective}.`,
				"warning",
			);
		}
		pi.setThinkingLevel(effective);
		return effective;
	}

	async function selectThinkingLevel(
		ctx: ExtensionContext,
		model: Model<Api>,
		role: "supervisor" | "executor" | "scout",
		pickDefault: (levels: readonly ModelThinkingLevel[]) => ThinkingLevel,
	): Promise<ThinkingLevel> {
		const levels = getSupportedThinkingLevels(model);
		const ordered = orderThinkingLevels(levels);
		const defaultLevel = pickDefault(levels);
		if (ordered.length <= 1) {
			return defaultLevel;
		}
		const options = [
			`${defaultLevel} (default)`,
			...ordered.filter((level) => level !== defaultLevel),
		];
		const choice = await selectScrollableOption(ctx, `Fusion ${role} thinking level`, options);
		if (choice === undefined) return defaultLevel;
		return (
			ordered.find((level) => level === choice.replace(/ \(default\)$/, "")) ??
			defaultLevel
		);
	}

	async function selectModelPair(
		ctx: ExtensionContext,
	): Promise<
		| {
				supervisor: Model<Api>;
				executor: Model<Api>;
				supervisorLabel: string;
				executorLabel: string;
				supervisorThinking: ThinkingLevel;
				executorThinking: ThinkingLevel;
				scoutThinking: ThinkingLevel;
			}
		| undefined
	> {
		let supervisor = state.supervisorModel;
		let supervisorThinking = state.supervisorThinking;
		if (supervisor) {
			const action = await askSkipOrChange(
				ctx,
				"supervisor",
				`Skip (keep ${modelLabel(supervisor)} · thinking ${supervisorThinking})`,
			);
			if (action === undefined) return undefined;
			if (action === "change") supervisor = undefined;
		}
		if (!supervisor) {
			supervisor = await selectModel(
				ctx,
				"Fusion supervisor model",
				"supervisor",
				ctx.model && isRecentModel(ctx.model) && isModelInTier(ctx.model, "supervisor")
					? modelLabel(ctx.model)
					: undefined,
				state.supervisorModel,
				state.supervisorThinking,
			);
			if (!supervisor) return undefined;
			supervisorThinking = await selectThinkingLevel(
				ctx,
				supervisor,
				"supervisor",
				defaultThinkingLevel,
			);
		}
		ctx.ui.notify(
			`Fusion supervisor: ${modelLabel(supervisor)} · thinking ${supervisorThinking}`,
			"info",
		);
		let executor = state.executorModel;
		let executorThinking = state.executorThinking;
		let scoutThinking = state.scoutThinking;
		if (executor) {
			const action = await askSkipOrChange(
				ctx,
				"executor",
				`Skip (keep ${modelLabel(executor)} · thinking ${executorThinking} · scout ${scoutThinking})`,
			);
			if (action === undefined) return undefined;
			if (action === "change") executor = undefined;
		}
		if (!executor) {
			executor = await selectModel(
				ctx,
				"Fusion executor model",
				"executor",
				undefined,
				state.executorModel,
				state.executorThinking,
			);
			if (!executor) return undefined;
			executorThinking = await selectThinkingLevel(
				ctx,
				executor,
				"executor",
				defaultThinkingLevel,
			);
			scoutThinking = await selectThinkingLevel(
				ctx,
				executor,
				"scout",
				scoutDefaultThinkingLevel,
			);
		}
		ctx.ui.notify(
			`Fusion executor: ${modelLabel(executor)} · thinking ${executorThinking} · scout ${scoutThinking}`,
			"info",
		);
		return {
			supervisor,
			executor,
			supervisorLabel: modelLabel(supervisor),
			executorLabel: modelLabel(executor),
			supervisorThinking,
			executorThinking,
			scoutThinking,
		};
	}

	async function selectExecutorBackend(ctx: ExtensionContext): Promise<void> {
		const durable = await loadDurableBackend();
		if (durable === undefined) {
			if (state.executorBackend === "durable") {
				state.executorBackend = "session";
				ctx.ui.notify(
					`Pi Durable unavailable (${durableUnavailable}); using the session backend.`,
					"warning",
				);
			}
			return;
		}
		const labels =
			state.executorBackend === "durable"
				? ["Keep durable (experimental)", "session (default)"]
				: ["Keep session (default)", "durable (experimental)"];
		const selected = await selectScrollableOption(ctx, "Fusion executor backend", labels);
		if (selected === undefined) return;
		state.executorBackend = selected.includes("durable") ? "durable" : "session";
	}

	async function configureModels(ctx: ExtensionContext): Promise<
		| {
				supervisor: Model<Api>;
				executor: Model<Api>;
				supervisorLabel: string;
				executorLabel: string;
				supervisorThinking: ThinkingLevel;
				executorThinking: ThinkingLevel;
				scoutThinking: ThinkingLevel;
			}
		| undefined
	> {
		const prevExecutor = state.executorModel;
		const prevExecutorThinking = state.executorThinking;
		const prevBackend = state.executorBackend;
		const pair = await selectModelPair(ctx);
		if (!pair) return undefined;
		state.supervisorModel = pair.supervisor;
		state.supervisorLabel = pair.supervisorLabel;
		state.supervisorThinking = pair.supervisorThinking;
		state.executorModel = pair.executor;
		state.executorLabel = pair.executorLabel;
		state.executorThinking = pair.executorThinking;
		state.scoutThinking = pair.scoutThinking;
		if (state.modeEnabled) {
			const modelSet = await pi.setModel(pair.supervisor);
			if (!modelSet) {
				ctx.ui.notify(
					`Cannot use ${modelLabel(pair.supervisor)} as supervisor: no credentials configured for ${pair.supervisor.provider}.`,
					"error",
				);
			} else {
				state.supervisorThinking = applySupervisorThinking(ctx, pair.supervisor, state.supervisorThinking);
			}
		}
		await selectExecutorBackend(ctx);
		if (
			pair.executor !== prevExecutor ||
			pair.executorThinking !== prevExecutorThinking ||
			state.executorBackend !== prevBackend
		) {
			disposeExecutor();
		}
		warmExecutor(ctx);
		updateWidget(ctx);
		return pair;
	}

	async function ensureExecutor(ctx: ExtensionContext): Promise<ExecutorHandle> {
		if (!state.executorModel) {
			throw new Error("No fusion executor model configured. Run /fusion or /fusion-mode first.");
		}
		if (!executorConfigMatches()) {
			disposeExecutor();
		}
		if (state.executorHandle) {
			return state.executorHandle;
		}
		if (!state.executorReady) {
			launchExecutor(ctx);
		}
		if (!state.executorReady) {
			throw new Error("Fusion executor session did not start.");
		}
		return state.executorReady;
	}

	pi.registerTool({
		name: "fusion_delegate",
		label: "Fusion Delegate",
		description:
			'Delegate implementation work to the Fusion executor agent. Call with action "execute" and a self-contained brief to start a task, then with action "revise" and consolidated feedback to request fixes (at most 3 revisions). After the final acceptance audit against the original task, action "final_fix" may be used once per run, in addition to the 3 revisions. Action "resume" is only for a durable run restored by /fusion-resume: it waits for the interrupted executor turn to finish and returns its report (pass "resume" as the brief). Pass size "small" for localized changes (fast path: lower executor thinking) or "standard" (default) for everything else.',
		parameters: Type.Object({
			action: Type.Union([
				Type.Literal("execute"),
				Type.Literal("revise"),
				Type.Literal("final_fix"),
				Type.Literal("resume"),
			]),
			brief: Type.String({ minLength: 1 }),
			size: Type.Optional(Type.Union([Type.Literal("small"), Type.Literal("standard")])),
		}),
		async execute(_toolCallId, params, signal, onUpdate, ctx): Promise<AgentToolResult<FusionToolDetails>> {
			const timings: FusionTimings = {};
			const respond = (
				text: string,
				error?: string,
				usage?: Usage,
				extras?: { output?: string; report?: ExecutorReport; diffStat?: string },
			): AgentToolResult<FusionToolDetails> => ({
				content: [{ type: "text", text }],
				details: {
					action: params.action,
					revisions: state.revisions,
					executor: executorLabel(),
					output: extras?.output ?? text,
					error,
					usage,
					timings,
					report: extras?.report,
					diffStat: extras?.diffStat,
					transcript: executorProgressText(),
				},
				usage,
			});
			const emit = (text: string): void => {
				onUpdate?.({
					content: [{ type: "text", text }],
					details: {
						action: params.action,
						revisions: state.revisions,
						executor: executorLabel(),
						output: text,
						timings,
						transcript: executorProgressText(),
					},
				});
			};
			const renderThrottle = createThrottle(() => {
				emit(executorProgressText());
				updateWidget(ctx);
			}, RENDER_THROTTLE_MS);
			const scheduleRender = renderThrottle.schedule;
			const timingLine = (): string =>
				`Timing: ready ${timings.readyMs ?? "-"}ms, first event ${timings.firstEventMs ?? "-"}ms, total ${timings.totalMs ?? "-"}ms`;

			if (changingMode) return respond("Fusion mode change is in progress.");
			if (resolvingRun) return respond("Fusion recovery resolution is in progress.");
			if ((await unresolvedRuns(ctx.cwd, state.runId)).length > 0) return respond("An interrupted Fusion run requires recovery before new delegation. Use /fusion-resume or /fusion-resolve.");
			if (changingMode) return respond("Fusion mode change is in progress.");
			if (resolvingRun) return respond("Fusion recovery resolution is in progress.");
			// A stopped run refuses new executor work; resume stays available as
			// the recovery path for an interrupted durable turn. A session-scoped
			// scout-only stop blocks everything in this session: no record
			// exists, so there is nothing to resume. A budget-blocked run
			// refuses new submissions the same way (resume exempt).
			if (state.activeRun?.stopped && params.action !== "resume" || !state.activeRun && state.sessionStop) return respond(STOPPED_RUN_REFUSAL);
			const budgetError = await budgetRefusal(params.action === "resume");
			if (budgetError) return respond(budgetError);
			const error = controller.validateDelegation(params.action, params.brief);
			if (error) return respond(error);

			const isRevision = params.action === "revise";
			const isFinalFix = params.action === "final_fix";
			const isResume = params.action === "resume";
			const isFollowUp = isRevision || isFinalFix;
			// Resume reuses the run's durable request identity; other actions mint one.
			const key = isResume
				? delegationKey("resume", state.activeRun?.runId ?? "", 0)
				: controller.requestIdFor(params.action, params.brief);
			const size = normalizeTaskSize(params.size);
			// Every level handed to the executor is supported by its model: an
			// unsupported configured level (GPT-6.2 has no `off`) clamps to the
			// closest supported one instead of relying on the host's silent
			// clamp inside `setThinkingLevel`.
			const effective = supportedThinkingLevel(
				size === "small"
					? smallTaskThinkingLevel(
							state.executorThinking,
							state.executorModel ? getSupportedThinkingLevels(state.executorModel) : [],
						)
					: state.executorThinking,
				state.executorModel ? getSupportedThinkingLevels(state.executorModel) : [],
			);
			const sizeNote = size === "small" ? ` (small task, thinking ${effective})` : "";
			const cached = isFollowUp ? state.activeRun?.results[key] : undefined;
			if (cached !== undefined) {
				return respond(`${cached}\n\n(cached result, already executed)`);
			}

			const beginError = controller.beginDelegation(params.action, isResume ? (await activeBackend()).capabilities : undefined, params.brief, isResume ? undefined : key);
			if (beginError) return respond(beginError);
			const startedAt = controller.now();
			state.delegationStartedAt = startedAt;
			let reasoningTotalChars = 0;
			let metricToolCalls = 0;
			let metricEditCalls = 0;
			const recordDelegation = (fields: {
				stopReason?: string;
				reportStatus?: string;
				usage: Usage;
			}): void => {
				const run = state.activeRun;
				if (!run) return;
				run.metrics ??= {
					backend: state.executorSessionBackend ?? state.executorBackend,
					startedAt: state.runStartedAt ?? new Date().toISOString(),
					delegations: [],
					supervisorUsage: state.supervisorUsage,
					scout: { calls: state.scoutCalls, ms: state.scoutMs, usage: state.scoutUsage },
				};
				run.metrics.delegations.push({
					action: params.action,
					size,
					briefChars: params.brief.length,
					thinking: effective,
					totalMs: timings.totalMs ?? controller.now() - startedAt,
					firstEventMs: timings.firstEventMs,
					reasoningChars: reasoningTotalChars,
					toolCalls: metricToolCalls,
					editCalls: metricEditCalls,
					...fields,
				});
			};
			try {
				if (isRevision) {
					setPhase(ctx, "revising");
					appendExecutorProgress(
						`[revision ${state.revisions}/${MAX_REVISIONS}] Executor resumed with ${executorLabel()}${sizeNote}`,
					);
				} else if (isFinalFix) {
					setPhase(ctx, "finalizing");
					appendExecutorProgress(
						`[final fix] Executor resumed with ${executorLabel()}${sizeNote}`,
					);
				} else if (isResume) {
					setPhase(ctx, "executing");
					appendExecutorProgress(
						`[resume] Waiting for the interrupted executor turn with ${executorLabel()}`,
					);
				} else {
					if (!state.executorModel) throw new Error("Fusion executor model is not configured; run /fusion or /fusion-config to select models before delegating.");
					if (state.executorUsed || !executorConfigMatches()) {
						disposeExecutor();
					}
					controller.prepareExecution(params.brief);
					// Scouting that preceded the run record is part of the same run:
					// its session-scope budget carries into the run's budget.
					const sessionBudget = state.sessionBudget;
					state.sessionBudget = undefined;
					state.activeRun = {
						runId: controller.newRunId(),
						cwd: ctx.cwd,
						task: params.brief,
						brief: params.brief,
						originalTask: state.originalTask,
						finalFixUsed: false,
						executor: {
							provider: state.executorModel?.provider ?? "",
							modelId: state.executorModel?.id ?? "",
							label: executorLabel(),
							thinking: state.executorThinking,
						},
						status: "running",
						revisions: 0,
						results: {},
						updatedAt: new Date().toISOString(),
						metrics: {
							backend: state.executorBackend,
							startedAt: state.runStartedAt ?? new Date().toISOString(),
							delegations: [],
							supervisorUsage: createEmptyUsage(),
							scout: { calls: 0, ms: 0, usage: createEmptyUsage() },
						},
						// Limits are configured before a run: the session-scoped
						// policy (absent keeps unlimited behavior) becomes the
						// run's persisted policy. Scouting that preceded the run
						// record carries its whole session budget across the
						// phase boundary — cost, missing readings, elapsed time,
						// attribution gaps, and the dedupe ring.
						...(state.budgetPolicy ? { policy: structuredClone(state.budgetPolicy) } : {}),
						...(sessionBudget !== undefined ? { budget: structuredClone(sessionBudget) } : { budget: createRunBudget() }),
					};
					state.runId = state.activeRun.runId;
					setPhase(ctx, "executing");
					appendExecutorProgress(`[execute] Executor started with ${executorLabel()}${sizeNote}`);
				}
				if (state.activeRun) {
					state.activeRun.status = "running";
					state.activeRun.revisions = state.revisions;
					state.activeRun.finalFixUsed = state.finalFixUsed;
					if (!isResume) state.activeRun.pending = { action: params.action as "execute" | "revise" | "final_fix", requestId: key };
				}
				emit(executorProgressText());
				if (signal?.aborted) throw new Error("Fusion delegation aborted.");
				if (!state.activeRun) throw new Error("Fusion run is unavailable.");
				await claimWorkspace(ctx, state.activeRun);
				const handle = await ensureExecutor(ctx);
				timings.readyMs = controller.now() - startedAt;
				if (state.activeRun) {
					const backend = state.executorSessionBackend ?? state.executorBackend;
					state.activeRun.backend = backend;
					const ref = handle.resumeRef();
					if (backend === "durable") {
						state.activeRun.conversationId = ref === undefined ? undefined : Number(ref);
						state.activeRun.sessionFile = undefined;
					} else {
						state.activeRun.sessionFile = ref;
					}
				}
				const promptText = controller.delegationPrompt(params.action, params.brief, !state.executorUsed);
				if (signal?.aborted) {
					await handle.abort();
					throw new Error("Fusion delegation aborted.");
				}
				const touchedFiles = new Set<string>();
				const toolStartTimes = new Map<string, number>();
				let liveText = "";
				let reasoningChars = 0;
				let reasoningStartedAt: number | undefined;
				const onEvent = (event: ExecutorEvent): void => {
					// Any observed executor event is worker activity (R3): it feeds
					// the advisory stale flag of the run's wait observation.
					runWaitClock.markActivity({ observation: "implementing" });
					if (timings.firstEventMs === undefined) {
						timings.firstEventMs = controller.now() - startedAt;
					}
					if (event.type === "reasoning_start") {
						reasoningChars = 0;
						reasoningStartedAt = controller.now();
						state.executorActivity = "reasoning";
						appendExecutorProgress("[reasoning] Executor is reasoning privately.");
						scheduleRender();
					} else if (event.type === "reasoning_delta") {
						reasoningChars += event.delta.length;
						reasoningTotalChars += event.delta.length;
						reasoningStartedAt ??= controller.now();
						state.executorActivity = `reasoning (${formatReasoningSize(reasoningChars)}, ${formatDuration(controller.now() - reasoningStartedAt)})`;
						scheduleRender();
					} else if (event.type === "text_start") {
						reasoningStartedAt = undefined;
						liveText = "";
						state.executorOutput = undefined;
					} else if (event.type === "text_delta") {
						liveText += event.delta;
						state.executorOutput = liveText;
						state.executorActivity = "writing";
						scheduleRender();
					} else if (event.type === "text_end") {
						const content = event.content.trim();
						if (content) {
							appendExecutorProgress(`[executor]\n${content}`);
						}
						liveText = "";
						state.executorOutput = undefined;
						state.executorActivity = "working";
						scheduleRender();
					} else if (event.type === "message_end") {
						if (
							state.activeRun &&
							(state.executorSessionBackend ?? state.executorBackend) === "session" &&
							!state.activeRun.sessionFile
						) {
							state.activeRun.sessionFile = handle.resumeRef();
							void persistRun();
						}
					} else if (event.type === "tool_start") {
						reasoningStartedAt = undefined;
						metricToolCalls += 1;
						toolStartTimes.set(event.toolCallId, controller.now());
						if (event.toolName === "edit" || event.toolName === "write") {
							metricEditCalls += 1;
							const path = touchedPath(event.args);
							if (path) touchedFiles.add(path);
						}
						state.executorActivity = `running ${describeExecutorTool(event.toolName, event.args)}`;
						appendExecutorProgress(`[tool] ${describeExecutorTool(event.toolName, event.args)}`);
						scheduleRender();
					} else if (event.type === "tool_update") {
						const partial = summarizeToolResult(event.partialResult, MAX_PROGRESS_CHARS);
						if (partial) {
							state.executorOutput = tailLines(partial, TOOL_STREAM_TAIL_LINES);
							scheduleRender();
						}
					} else if (event.type === "tool_end") {
						const toolStartedAt = toolStartTimes.get(event.toolCallId);
						toolStartTimes.delete(event.toolCallId);
						const elapsed =
							toolStartedAt !== undefined
								? ` ${formatDuration(controller.now() - toolStartedAt)}`
								: "";
						appendExecutorProgress(
							`[${event.isError ? "failed" : "done"}${elapsed}] ${event.toolName}`,
						);
						const summary = summarizeToolResult(event.result);
						if (summary) {
							appendExecutorProgress(`[result]\n${summary}`);
						}
						state.executorOutput = undefined;
						state.executorActivity = `${event.toolName} ${event.isError ? "failed" : "completed"}`;
						scheduleRender();
					}
				};
				state.executorUsed = true;
				if (!isResume) await handle.setThinking(effective);
				const model = state.executorSessionModel;
				if (!model || !state.runId) throw new Error("Fusion executor model or run identity is unavailable.");
				const backend = await activeBackend();
				const runtime = createPiWorkerRuntime(backend, () => model, { disposeBackend: false });
				const worker = runtime.adoptExecutor(workspaceLease!.manifest.owner, { role: "executor", model: piModelConfig(model, state.executorSessionThinking ?? state.executorThinking) }, handle);
				activeWorker = { runtime, worker };
				const requestId = isResume ? state.activeRun?.pending?.requestId : key;
				if (!requestId) throw new Error("Fusion executor request identity is unavailable.");
				controller.bindWorkerRuntime(runtime);
				return await controller.performWorkerDelegation({ runId: state.runId, requestId, worker, prompt: promptText, variant: effective }, { signal, onEvent: ({ event }) => onEvent(event) }, {
					// Authoritative in-sequence re-check: an interrupted run in this
					// workspace must recover before any submission is recorded.
					claim: async () => {
						if ((await unresolvedRuns(ctx.cwd, state.runId)).length > 0) {
							throw new Error("An interrupted Fusion run requires recovery before new delegation. Use /fusion-resume or /fusion-resolve.");
						}
						await claimWorkspace(ctx, state.activeRun!);
					},
					recordIntent: () => persistRunCritical(),
					snapshot: () => snapshotWorkspace(ctx.cwd, gitExec),
					// A stop recorded while the setup above was awaiting cancels
					// the pending turn here, immediately before submission — the
					// stop already marked the run and aborted an idle executor
					// handle. Resume stays exempt: reattaching to the original
					// durable submission is the sanctioned recovery path for a
					// stopped run. The budget gate rechecks here too (a limit
					// can be crossed by a late reading during setup), and the
					// turn's active clock starts only after both gates pass.
					submissionGate: async () => {
						if (!isResume && state.activeRun?.stopped) throw new Error("Fusion executor stopped before submission.");
						const refusal = await budgetRefusal(isResume, true);
						if (refusal) throw new Error(`Fusion run budget: ${refusal}`);
						budgetClock = new ActiveClock();
						budgetClock.start();
						armBudgetTimer(ctx);
					},
					recordReference: () => persistRunCritical(),
					collect: async (translated, workspaceBefore) => {
						lastWorkerResult = { requestId: translated.requestId, status: terminalExecutorStatus(translated.status), text: translated.text };
						const output = runtime.nativeResult(translated);
						if (!output) throw new Error("Pi executor result is unavailable.");
						if (state.activeRun && (state.executorSessionBackend ?? state.executorBackend) === "session") {
							state.activeRun.sessionFile = handle.resumeRef();
						}
						return { output, workspaceBefore, workspaceAfter: await snapshotWorkspaceAfter(workspaceBefore, gitExec) };
					},
					settle: async ({ output, workspaceBefore, workspaceAfter }) => {
						timings.totalMs = controller.now() - startedAt;
						state.lastTimings = { ...timings };
						const usage = output.usage;
						state.executorUsage = addUsage(state.executorUsage, usage);
						// The executor turn's observed usage and active time land in
						// the run's budget; a spend limit crossed here blocks the
						// next admission (in-flight spend can exceed a threshold).
						recordBudgetTurn("executor", usage, state.executorModel?.provider, commitBudgetClock());
						disarmBudgetTimer();
						if (output.stopReason === "error" || output.stopReason === "aborted") {
							const reason = output.errorMessage ? `: ${output.errorMessage}` : "";
							state.executorActivity = "failed";
							appendExecutorProgress(
								`[failed] Executor stopped with status "${output.stopReason}"${reason}.`,
							);
							updateWidget(ctx);
							renderThrottle.flush();
							const text = `Fusion executor stopped with status "${output.stopReason}"${reason}.\n\nExecutor usage this delegation: ${formatUsageSummary(usage)}\nExecutor usage this run: ${formatUsageSummary(state.executorUsage)}\n${timingLine()}`;
							recordDelegation({ stopReason: output.stopReason, usage });
							await controller.persistSettlement(output.stopReason === "error" ? "error" : "cancelled", async () => {
								if (!state.activeRun) return;
								state.activeRun.status = "failed";
								state.activeRun.revisions = state.revisions;
								state.activeRun.results[key] = text;
								const pending = state.activeRun.pending;
								delete state.activeRun.pending;
								try { await persistRunCritical(); } catch (error) { state.activeRun.pending = pending; throw error; }
							});
							controller.setUncertain(false);
							// The recovery facts changed (the outcome settled): the
							// widget's recovery line must not outlive the settlement.
							updateWidget(ctx);
							return respond(
								text,
								output.errorMessage ?? output.stopReason,
								usage,
							);
						}
						state.executorActivity = "finished";
						appendExecutorProgress("[finished] Executor completed the delegation.");
						setPhase(ctx, "reviewing");
						const parsed = controller.executorReport(output.text);
						const diffStat = workspaceAfter ? await workspaceDiffStat(workspaceBefore, gitExec, touchedFiles, workspaceAfter) : undefined;
						const evidence = await workspaceEvidenceRefs(workspaceBefore, gitExec, touchedFiles, workspaceAfter);
						lastWorkerResult = { requestId: lastWorkerResult?.requestId ?? key, status: lastWorkerResult?.status ?? "completed", text: lastWorkerResult?.text ?? "", evidence: evidence ?? [] };
						renderThrottle.flush();
						const text = `${formatCompactReport(parsed.report, diffStat, parsed.prose, isResume ? ["resumed after restart"] : [])}\n\nExecutor usage this delegation: ${formatUsageSummary(usage)}\nExecutor usage this run: ${formatUsageSummary(state.executorUsage)}\n${timingLine()}`;
						recordDelegation({ reportStatus: parsed.report.status, usage });
						await controller.persistSettlement("completed", async () => {
							if (!state.activeRun) return;
							state.activeRun.status = "done";
							state.activeRun.revisions = state.revisions;
							state.activeRun.results[key] = text;
							const pending = state.activeRun.pending;
							delete state.activeRun.pending;
							try { await persistRunCritical(); } catch (error) { state.activeRun.pending = pending; throw error; }
						});
						controller.setUncertain(false);
						// The recovery facts changed (the outcome settled): the
						// widget's recovery line must not outlive the settlement.
						updateWidget(ctx);
						return respond(
							text,
							undefined,
							usage,
							{
								output: parsed.prose || output.text,
								report: parsed.report,
								diffStat,
							},
						);
					},
				});
			} catch (error) {
				controller.failDelegation();
				if (isResume) controller.setUncertain(true);
				if (!controller.submissionBegan && !controller.uncertain) controller.clearPending();
				timings.totalMs = controller.now() - startedAt;
				state.lastTimings = { ...timings };
				// A turn that ran but never settled counts its active time; its
				// usage reading is a coverage gap (unknown, never zero). A
				// failure before any submission leaves no turn to record.
				if (controller.submissionBegan) recordBudgetTurn("executor", undefined, state.executorModel?.provider, commitBudgetClock());
				else commitBudgetClock();
				disarmBudgetTimer();
				state.executorActivity = "failed";
				const message = error instanceof Error ? error.message : String(error);
				appendExecutorProgress(`[failed] ${message}`);
				updateWidget(ctx);
				renderThrottle.flush();
				const text = `Fusion delegation failed: ${message}\n${timingLine()}`;
				recordDelegation({ stopReason: "error", usage: createEmptyUsage() });
				if (state.activeRun) {
					// A recorded write-ahead intent survives failure: the exact request
					// stays blocked (uncertain) until reconciliation or explicit
					// resolution, and never gets lost because the native write failed.
					const priorPending = workspaceLease?.manifest.pending;
					const intentOwnsKey = !controller.submissionBegan && !controller.uncertain && !!priorPending && priorPending.requestId === key;
					if (!controller.submissionBegan && !controller.uncertain && !intentOwnsKey) {
						controller.clearPending();
						delete state.activeRun.pending;
					}
					if (intentOwnsKey) {
						controller.setPending({ action: params.action as "execute" | "revise" | "final_fix", requestId: key });
						controller.setUncertain(true);
						state.activeRun.pending = { action: params.action as "execute" | "revise" | "final_fix", requestId: key };
					}
					state.activeRun.status = controller.uncertain ? "interrupted" : "failed";
					state.activeRun.revisions = state.revisions;
					state.activeRun.finalFixUsed = state.finalFixUsed;
					if (controller.submissionBegan && !controller.uncertain) state.activeRun.results[key] = text;
					try { await persistRunCritical(); } catch { controller.setUncertain(true); }
				}
				return respond(text, message);
			} finally {
				renderThrottle.cancel();
				controller.endDelegation(params.action);
				state.delegationStartedAt = undefined;
				activeWorker = undefined;
				disarmBudgetTimer();
				// One render after the transition ends: the widget's recovery
				// line reflects the settled facts (a retained uncertain
				// request names the derived action; a settled one drops it).
				updateWidget(ctx);
			}
		},
		renderCall(args, theme) {
			return new Text(
				theme.fg("toolTitle", theme.bold("fusion_delegate ")) + theme.fg("muted", args.action),
				0,
				0,
			);
		},
		renderResult(result, { isPartial }, theme) {
			const details = result.details as FusionToolDetails | undefined;
			const transcript = details?.transcript;
			if (details?.report && !isPartial) {
				const lines: string[] = [];
				if (transcript) {
					const transcriptLines = transcript.split("\n");
					const tail = transcriptLines.slice(-TRANSCRIPT_TAIL_LINES);
					if (transcriptLines.length > tail.length) {
						lines.push(theme.fg("muted", `… ${transcriptLines.length - tail.length} earlier lines`));
					}
					for (const line of tail) {
						lines.push(theme.fg("muted", line));
					}
					lines.push("");
				}
				let inBlockers = false;
				for (const line of formatCompactReport(
					details.report,
					details.diffStat,
					details.output,
				).split("\n")) {
					if (!line.startsWith("- ") && line !== "Blockers:") inBlockers = false;
					if (line === "Blockers:") inBlockers = true;
					if (line.startsWith("Status:")) {
						lines.push(theme.fg("text", theme.bold(line)));
					} else if (line === "Review: light") {
						lines.push(theme.fg("success", line));
					} else if (line.startsWith("Review:")) {
						lines.push(theme.fg("warning", line));
					} else if (line.startsWith("- PASS")) {
						lines.push(theme.fg("success", line));
					} else if (line.startsWith("- FAIL") || inBlockers) {
						lines.push(theme.fg("error", line));
					} else {
						lines.push(theme.fg("text", line));
					}
				}
				return new Text(lines.join("\n"), 0, 0);
			}
			const fallback = result.content.find((part) => part.type === "text");
			const text = transcript || (fallback?.type === "text" ? fallback.text : "");
			const color = details?.error ? "error" : isPartial ? "muted" : "text";
			return new Text(theme.fg(color, text), 0, 0);
		},
	});

	pi.registerTool({
		name: "fusion_scout",
		label: "Fusion Scout",
		description:
			"Ask the Fusion scout read-only questions about this repository. Runs on the configured scout model (the executor's by default) in an isolated session with read-only tools (read, grep, find, ls). Pass 1-5 questions; each call answers all of them with path:line citations. At most 4 calls per run.",
		parameters: Type.Object({
			questions: Type.Array(Type.String({ minLength: 1 }), { minItems: 1, maxItems: 5 }),
			model: Type.Optional(Type.Literal("supervisor", { description: SCOUT_MODEL_PARAMETER_DESCRIPTION })),
		}),
		async execute(_toolCallId, params, signal, onUpdate, ctx): Promise<AgentToolResult<FusionScoutDetails>> {
			let scoutTranscript: string[] = [];
			let scoutActivity = "scouting";
			const appendScoutProgress = (entry: string): void => {
				scoutTranscript = appendProgressEntry(scoutTranscript, entry);
			};
			// Run-scope ownership: this scout belongs to the active run. A stop
			// interrupts its in-flight turn together with the executor's, so the
			// extension holds its own abort plus the flight the stop can await
			// for delivery and, when the turn provably ends in this process, its
			// confirmed terminal outcome.
			const scoutStop = new AbortController();
			let settleScoutWorker!: (outcome: { state: "delivered"; terminal?: "completed" | "error" | "cancelled" } | { state: "failed"; error?: string }) => void;
			let scoutFlightSettled = false;
			const scoutWorkerFlight: StopWorkerFlight = new Promise((resolve) => { settleScoutWorker = resolve; });
			const settleScoutFlight = (outcome: { state: "delivered"; terminal?: "completed" | "error" | "cancelled" } | { state: "failed"; error?: string }): void => {
				if (scoutFlightSettled) return;
				scoutFlightSettled = true;
				settleScoutWorker(outcome);
			};
			// The scout obeys both the host's cancellation and a stop through
			// this extension-owned controller.
			const scoutSignal = signal !== undefined && typeof AbortSignal.any === "function"
				? AbortSignal.any([signal, scoutStop.signal])
				: (() => { const forward = new AbortController(); if (signal !== undefined) signal.addEventListener("abort", () => forward.abort(), { once: true }); scoutStop.signal.addEventListener("abort", () => forward.abort(), { once: true }); return forward.signal; })();
			const scoutTranscriptText = (): string => {
				const transcript = formatProgressTranscript(scoutTranscript);
				const header = `Fusion scout: ${scoutActivity}`;
				return transcript ? `${header}\n\n${transcript}` : header;
			};
			const respond = (text: string, error?: string, usage?: Usage): AgentToolResult<FusionScoutDetails> => ({
				content: [{ type: "text", text }],
				details: {
					answer: text,
					error,
					usage,
					transcript: scoutTranscriptText(),
				},
				usage,
			});
			const emit = (text: string): void => {
				onUpdate?.({
					content: [{ type: "text", text }],
					details: {
						answer: text,
						transcript: scoutTranscriptText(),
					},
				});
			};
			const renderThrottle = createThrottle(() => {
				emit(scoutTranscriptText());
				updateWidget(ctx);
			}, RENDER_THROTTLE_MS);
			const scheduleRender = renderThrottle.schedule;

			const limitError = scoutLimitError(state.scoutCalls);
			if (limitError) return respond(limitError);

			if (state.activeRun?.stopped || state.sessionStop) return respond(STOPPED_RUN_REFUSAL);
			const scoutBudgetError = await budgetRefusal(false);
			if (scoutBudgetError) return respond(scoutBudgetError);

			if (!state.executorModel) {
				return respond("No fusion executor model configured. Run /fusion-config first.");
			}
			const scoutChoice = scoutModelFor(state.scoutModel, params.model);
			const scoutModel = scoutChoice.model === "supervisor" ? state.supervisorModel : state.executorModel;
			if (!scoutModel) return respond("No Fusion supervisor model configured for the scout. Run /fusion-config supervisor <provider>/<model> first.");
			// An escalated call is a one-off check: it runs with low thinking
			// to keep the stronger model's cost and time bounded.
			const scoutLevel = supportedThinkingLevel(scoutChoice.escalated ? "low" : state.scoutThinking, getSupportedThinkingLevels(scoutModel));

			const scoutError = controller.beginScout({ escalated: scoutChoice.escalated });
			if (scoutError) return respond(scoutError);
			const scoutStartedAt = controller.now();
			const previousPhase = state.phase;
			setPhase(ctx, "scouting");
			appendScoutProgress(`[scout] Scouting ${params.questions.length} question(s) with ${modelLabel(scoutModel)}${scoutChoice.escalated ? " (supervisor check)" : ""}`);
			emit(scoutTranscriptText());
			activeScoutAgent = { interrupt: () => { scoutStop.abort(); return scoutWorkerFlight; } };
			try {
				// A stop or a budget block may have engaged while the scout's
				// setup above awaited. Recheck immediately before submission: a
				// stopped run never admits scout work, with or without a live
				// executor turn, and the turn's active clock starts only after
				// both gates pass.
				if (state.activeRun?.stopped || state.sessionStop) {
					appendScoutProgress(`[failed] Fusion run stopped; scout not started.`);
					renderThrottle.flush();
					return respond(STOPPED_RUN_REFUSAL, "This Fusion run was stopped.");
				}
				const scoutGateRefusal = await budgetRefusal(false, true);
				if (scoutGateRefusal) {
					appendScoutProgress(`[failed] Fusion run budget: scout not started.`);
					renderThrottle.flush();
					return respond(scoutGateRefusal);
				}
				budgetClock = new ActiveClock();
				budgetClock.start();
				// The scout's turn is live work too: the bounded timer must
				// request cancellation through the stop path when the active
				// time limit elapses mid-scout, exactly like the executor's.
				armBudgetTimer(ctx);
				const result = await (await activeBackend()).scout({
					cwd: ctx.cwd,
					model: scoutModel,
					thinking: scoutLevel,
					prompt: buildScoutPrompt(params.questions),
					maxToolCalls: MAX_SCOUT_TOOL_CALLS,
					signal: scoutSignal,
					onEvent: (event) => {
						if (event.type === "tool_start") {
							scoutActivity = `running ${describeExecutorTool(event.toolName, event.args)}`;
							state.scoutActivity = scoutActivity;
							appendScoutProgress(`[tool] ${describeExecutorTool(event.toolName, event.args)}`);
							scheduleRender();
						} else if (event.type === "tool_end") {
							appendScoutProgress(`[${event.isError ? "failed" : "done"}] ${event.toolName}`);
							scoutActivity = `${event.toolName} ${event.isError ? "failed" : "completed"}`;
							state.scoutActivity = scoutActivity;
							scheduleRender();
						}
					},
				});
				const capped = result.capped;
				const output = result;
				const usage = result.usage;
				state.scoutUsage = addUsage(state.scoutUsage, usage);
				// The scout turn's observed usage and active time land in the
				// run's budget (or the session budget before a record exists).
				recordBudgetTurn("scout", usage, scoutModel.provider, commitBudgetClock());
				// Shared response policy: capping, truncation, status line, and usage.
				// The adapter keeps its transcript, details, and rendering behavior.
				const status = result.stopReason === "error" ? "error" : result.stopReason === "aborted" ? "cancelled" : "completed";
				// The turn provably ended in this process, so the stop flight can
				// carry the confirmed terminal outcome, not just delivery.
				settleScoutFlight(scoutStop.signal.aborted && status === "error" ? { state: "delivered", terminal: "cancelled" } : { state: "delivered", terminal: status });
				const { text, error } = formatScoutResponse({ status, text: output.text, errorMessage: output.errorMessage, capped, usage: piWorkerUsage(usage) });
				if (capped && output.text.trim()) {
					appendScoutProgress(
						`[capped] Scout stopped after ${MAX_SCOUT_TOOL_CALLS} tool calls.`,
					);
				} else if (status === "error" || status === "cancelled") {
					appendScoutProgress(
						`[failed] Scout stopped with status "${output.stopReason}"${output.errorMessage ? `: ${output.errorMessage}` : ""}.`,
					);
				} else {
					appendScoutProgress("[done] Scout answered.");
				}
				renderThrottle.flush();
				return respond(text, error, usage);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				// A pre-submission or mid-flight abort for a stop lands here as a
				// provable cancellation; a natural failure reports as failed.
				settleScoutFlight(scoutStop.signal.aborted ? { state: "delivered", terminal: "cancelled" } : { state: "failed", error: message });
				appendScoutProgress(`[failed] ${message}`);
				renderThrottle.flush();
				// A scout turn that ended without a usage reading is a coverage
				// gap: its spend stays unknown, never zero.
				recordBudgetTurn("scout", undefined, scoutModel.provider, commitBudgetClock());
				return respond(`Fusion scout failed: ${message}`, message);
			} finally {
				state.scoutMs += controller.now() - scoutStartedAt;
				disarmBudgetTimer();
				renderThrottle.cancel();
				if (state.phase === "scouting") {
					setPhase(ctx, previousPhase);
				}
				activeScoutAgent = undefined;
			}
		},
		renderCall(args, theme) {
			return new Text(
				theme.fg("toolTitle", theme.bold("fusion_scout ")) +
					theme.fg("muted", `${args.questions.length} question(s)`),
				0,
				0,
			);
		},
		renderResult(result, { isPartial }, theme) {
			const details = result.details as FusionScoutDetails | undefined;
			const fallback = result.content.find((part) => part.type === "text");
			const text =
				(isPartial ? details?.transcript : undefined) ||
				(fallback?.type === "text" ? fallback.text : "");
			const color = details?.error ? "error" : isPartial ? "muted" : "text";
			return new Text(theme.fg(color, text), 0, 0);
		},
	});

	// Shared stop path: the fusion_stop tool (supervisor-initiated) and the
	// /fusion-stop command (user-initiated, dispatchable while the supervisor
	// is blocked inside a delegation tool call) must keep identical
	// semantics — same marker, same per-worker scope, abort delivery, and
	// persistence rules. The stop scope is the whole run: the executor and
	// every scout this run owned.
	let activeScoutAgent: { interrupt: () => StopWorkerFlight } | undefined;
	type StopRecap = { text: string; stopped: boolean; abort: FusionStopDetails["abort"]; workers: StopWorkerState[] };
	const shortStopReason = (text: string): string => text.length > 80 ? `${text.slice(0, 77)}...` : text;
	const stopCurrentRun = async (ctx: ExtensionContext, reason?: string, kind?: "operator" | "policy"): Promise<StopRecap> => {
		const noRun = (text: string): StopRecap => ({ text, stopped: false, abort: "skipped", workers: [] });
		if (changingMode) return noRun("Fusion mode change is in progress; retry the stop afterwards.");
		if (resolvingRun) return noRun("Fusion recovery resolution is in progress; retry the stop afterwards.");
		// Scout-only scope: a run record materializes at the first executor
		// delegation, so a stop landing on the scout-only phase interrupts the
		// live scout and carries the stop in this session instead of a record.
		// Nothing is recoverable after a restart because scout turns are
		// in-memory-only and no pending executor request ever existed.
		if (!state.activeRun && activeScoutAgent !== undefined) {
			const at = new Date().toISOString();
			const settled = await new Promise<{ state: "delivered"; terminal?: "completed" | "error" | "cancelled" } | { state: "failed"; error?: string }>((resolve) => {
				const timer = setTimeout(() => resolve({ state: "failed", error: "the bounded stop wait elapsed without the scout turn ending" }), 1500);
				void activeScoutAgent!.interrupt().then((outcome) => { clearTimeout(timer); resolve(outcome); });
			});
			state.sessionStop = { at, ...(reason?.trim() ? { reason: shortStopReason(reason) } : {}) };
			const scoutWorker = {
				role: "scout" as const,
				delivery: (settled.state === "failed" ? "failed" : "delivered") as "delivered" | "failed",
				termination: (settled.state === "delivered" && settled.terminal !== undefined ? { proof: "ended", terminal: settled.terminal } : { proof: "unconfirmed" }) as StopWorkerState["termination"],
				...(settled.state === "failed" && settled.error !== undefined ? { error: settled.error } : {}),
				...(state.scoutActivity !== undefined ? { detail: state.scoutActivity } : {}),
			};
			const text = [
				`Fusion scout stopped (task "${shortStopReason(state.task ?? "")}"). The run record materializes at the first executor delegation, so this stop is held in this session only; no recovery is possible after a restart because no executor request ever existed.`,
				`Scout: ${state.scoutActivity ?? "no scout activity was observed"}.`,
				describeStopWorker(scoutWorker),
				"No further executor or scout work will run in this session.",
			].join("\n");
			appendExecutorProgress(`[stop] Scout stopped before any executor delegation.`);
			clearRunWait();
			disarmBudgetTimer();
			updateWidget(ctx);
			return { text, stopped: true, abort: "skipped", workers: [scoutWorker] };
		}
		// The exact workspace the recap's displayed resolution command quotes;
		// unavailable canonicalization falls back to the interactive
		// /fusion-resolve path.
		if (recoveryWorkspaceReady() === undefined) {
			try { recoveryWorkspace = await canonical(ctx.cwd); } catch { recoveryWorkspace = ""; }
		}
		const outcome = await stopFusionRun({
			activeRun: state.activeRun,
			// A live delegation is interruptible even when its outcome is not
			// yet "uncertain": the user command path must abort the executor
			// directly instead of waiting for a host interruption of the
			// blocked supervisor.
			uncertain: controller.uncertain || controller.state.delegating,
			// The stop plans the scout interruption from the backend kind this
			// run actually delegated on: both Pi backends interrupt workers
			// through their handles (workerAbort). A run without any backend
			// plans "unsupported" honestly, never a silent no-op. The
			// reattachment facts are the backend's real ones — a durable turn
			// reattaches, a session turn cannot — so the recap's recovery line
			// routes by the same capability the resume surface will.
			capabilities: piStopCapabilities(state.executorSessionBackend ?? state.executorBackend),
			// The active delegation's abort cancels the turn's own signal, so an
			// abort landing during the runtime's per-turn awaits (setThinking,
			// between the submission gate and the prompt) hits the runtime's
			// pre-submission checks, not only an idle native handle.
			abortExecutor: async () => {
				const handle = state.executorHandle ?? await state.executorReady;
				if (!handle) throw new Error("No executor handle is available in this session.");
				try { await activeWorker?.runtime.abort(activeWorker.worker); } catch {}
				await handle.abort();
			},
			// The run's live scout: interrupt its in-flight session turn;
			// undefined when no scout is active is the liveness gate that
			// leaves any restored scout record reported as-is.
			...(activeScoutAgent !== undefined ? { interruptScout: () => activeScoutAgent!.interrupt() } : {}),
			scoutActivity: state.scoutActivity,
			// Session-scoped live aborts: only these prove an operation is
			// still running, never the persisted "pending" marker.
			flights: stopFlights,
			workspace: recoveryWorkspaceReady(),
			executorLabel: executorLabel(),
			backend: state.executorSessionBackend ?? state.executorBackend,
			activity: state.executorActivity,
			transcriptTail: state.executorTranscript.slice(-5),
			persist: persistRunCritical,
			...(kind !== undefined ? { kind } : {}),
		}, reason);
		appendExecutorProgress(`[stop] ${outcome.text.split("\n")[0]}`);
		// The run ended: its wait observation is disposed with it (R3), and a
		// paused budget timer must not outlive the stopped run.
		clearRunWait();
		disarmBudgetTimer();
		updateWidget(ctx);
		return outcome;
	};

	pi.registerTool({
		name: "fusion_stop",
		label: "Fusion Stop",
		description:
			"Stop the Fusion executor for the current run and return a bounded recap of what ran and what to do next. The stop scope is the whole run: the executor and every scout it owns; each worker's interruption delivery and confirmed outcome are reported separately. Call this immediately when the user asks to stop, cancel, or halt the executor; do not start more executor or scout work afterwards. The recap is deterministic state, not a model summary: last observed activity, pending request, abort delivery, and the recovery path. Partial edits stay in the working tree.",
		parameters: Type.Object({
			reason: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
		}),
		async execute(_toolCallId, params, _signal, onUpdate, ctx): Promise<AgentToolResult<FusionStopDetails>> {
			const respond = (recap: string, stopped: boolean, abort: FusionStopDetails["abort"], workers?: StopWorkerState[]): AgentToolResult<FusionStopDetails> => ({
				content: [{ type: "text", text: recap }],
				details: { recap, stopped, abort, ...(workers !== undefined ? { workers: workers.map((worker) => ({ role: worker.role, delivery: worker.delivery, ...(worker.termination.proof === "ended" ? { terminal: worker.termination.terminal } : {}), ...(worker.error !== undefined ? { error: worker.error } : {}) })) } : {}) },
			});
			const outcome = await stopCurrentRun(ctx, params.reason);
			onUpdate?.({ content: [{ type: "text", text: outcome.text }], details: { recap: outcome.text, stopped: outcome.stopped, abort: outcome.abort } });
			return respond(outcome.text, outcome.stopped, outcome.abort, outcome.workers);
		},
		renderCall(_args, theme) {
			return new Text(theme.fg("toolTitle", theme.bold("fusion_stop ")), 0, 0);
		},
		renderResult(result, _meta, theme) {
			const details = result.details as FusionStopDetails | undefined;
			const fallback = result.content.find((part) => part.type === "text");
			const text = (details?.recap ?? (fallback?.type === "text" ? fallback.text : "")) || "Fusion stop";
			const color = details && !details.stopped ? "error" : "text";
			return new Text(theme.fg(color, text), 0, 0);
		},
	});

	// Dispatchable while the supervisor is blocked inside a delegation tool
	// call: Pi executes extension commands immediately during streaming
	// (agent-session prompt handling), so this path never waits for the
	// blocked supervisor.
	// R5 diagnostics. The default report is computed from local, read-only
	// surfaces only — the host's model catalog and its own validation, the
	// backend capability tables, the read-only ownership storage probe, and
	// the shared R4 recovery derivation — and never performs a model call,
	// never submits work, and never carries a credential value (the explicit
	// auth probe reads posture only). The existing resolvers are reused; the
	// doctor introduces no second validation.
	async function piDoctorFacts(ctx: ExtensionContext, authProbe: boolean): Promise<DoctorFacts> {
		const identity = await loadedPackageIdentity(import.meta.url);
		const fusionVersion = identity ? `${identity.name}@${identity.version}` : "unknown";
		let hostVersion: string | undefined;
		try {
			const resolved = import.meta.resolve("@earendil-works/pi-coding-agent");
			const host = await loadedPackageIdentity(resolved);
			hostVersion = host ? `${host.name}@${host.version}` : undefined;
		} catch { /* not observable on this runtime */ }

		const catalog = collectModels(ctx);
		const catalogProblem = (() => { try { return typeof ctx.modelRegistry.getError === "function" ? ctx.modelRegistry.getError() : undefined; } catch { return undefined; }})();
		const activeTools = (() => { try { return pi.getActiveTools(); } catch { return [] as string[]; }})();
		const configuredToolNames = (() => { try { return typeof pi.getAllTools === "function" ? pi.getAllTools().map((tool) => tool.name) : undefined; } catch { return undefined; }})();
		const expectedTools = ["fusion_delegate", "fusion_scout", "fusion_stop"];
		const known = new Set([...(configuredToolNames ?? []), ...activeTools]);
		// Registration is proven only against the host's own tool list; when the
		// host does not expose one, this extension's own registerTool calls are
		// reported with the limitation stated instead of a fake failure.
		const registeredTools = configuredToolNames ? expectedTools.filter((name) => known.has(name)) : [...expectedTools, ...activeTools.filter((name) => expectedTools.includes(name))];
		const gatedTools = registeredTools.filter((name) => !activeTools.includes(name));
		const authReadable = (() => { try { return typeof ctx.modelRegistry.hasConfiguredAuth === "function" || typeof ctx.modelRegistry.getProviderAuthStatus === "function"; } catch { return false; }})();
		const authOf = (model: Model<Api>, provider: string): DoctorModelFact["auth"] | undefined => {
			if (!authReadable) return undefined;
			try {
				const has = typeof ctx.modelRegistry.hasConfiguredAuth === "function" ? ctx.modelRegistry.hasConfiguredAuth(model) : undefined;
				const status = typeof ctx.modelRegistry.getProviderAuthStatus === "function" ? ctx.modelRegistry.getProviderAuthStatus(provider) : undefined;
				const configured = has === true || (status?.configured ?? false);
				return { configured, ...(status?.source !== undefined ? { source: status.source } : {}) };
			} catch { return undefined; }
		};
		const modelFacts: DoctorModelFact[] = [];
		const pushModel = (role: "supervisor" | "executor", model: Model<Api> | undefined, label?: string): void => {
			if (!model) return;
			// Credential posture is only read for the explicit auth probe: the
			// default report stays about availability, and the probe states what
			// this host can validate locally.
			const auth = authProbe ? authOf(model, model.provider) : undefined;
			modelFacts.push({
				role,
				label: label ?? `${model.provider}/${model.id}`,
				inCatalog: catalog.some((candidate) => candidate.provider === model.provider && candidate.id === model.id),
				...(auth ? { auth } : {}),
				...(isRecentModel(model) && !isModelInTier(model, role)
					? { policyNote: `outside the ${RECENT_MODEL_COHORT} ${role} tier policy (validated when selected; the cohort may have moved)` }
					: {}),
			});
		};
		pushModel("supervisor", state.supervisorModel);
		pushModel("executor", state.executorModel);
		// A run's persisted executor model is the one that matters mid-run;
		// it must stay in the live catalog even when the session default moved.
		const runExecutor = state.activeRun?.executor;
		if (runExecutor && (!state.executorModel || state.executorModel.provider !== runExecutor.provider || state.executorModel.id !== runExecutor.modelId)) {
			const runModel = ctx.modelRegistry.find(runExecutor.provider, runExecutor.modelId);
			const runAuth = authProbe && runModel ? authOf(runModel, runExecutor.provider) : undefined;
			modelFacts.push({
				role: "executor",
				label: `${runExecutor.label} (this run)`,
				inCatalog: !!runModel || catalog.some((candidate) => candidate.provider === runExecutor.provider && candidate.id === runExecutor.modelId),
				...(runAuth ? { auth: runAuth } : {}),
			});
		}
		const ownershipProbe = await inspectOwnershipStorage().catch((error: unknown): Awaited<ReturnType<typeof inspectOwnershipStorage>> => ({
			directory: "-", ready: false, initialized: false,
			problem: error instanceof Error ? error.message : String(error),
		}));
		const ownershipOverride = process.env.FUSION_OWNERSHIP_DIR !== undefined
			? "FUSION_OWNERSHIP_DIR is set; every Pi and OpenCode process for this workspace must use the same value"
			: undefined;

		const canonicalWorkspace = await canonical(ctx.cwd).catch(() => undefined);
		if (canonicalWorkspace !== undefined) recoveryWorkspace ??= canonicalWorkspace;
		const sessionId = ctx.sessionManager.getSessionId();
		let owned: RunManifest | undefined = workspaceLease?.manifest;
		let registryProblem: string | undefined;
		if (!owned && canonicalWorkspace !== undefined && ownershipProbe.initialized) {
			try { owned = (await (await registry()).inspect(canonicalWorkspace))?.manifest; }
			catch (error) { registryProblem = error instanceof Error ? error.message : String(error); }
		}
		const conflicts: string[] = [];
		if (registryProblem) conflicts.push(`the ownership registry could not be read: ${registryProblem}`);
		if (controller.uncertain) conflicts.push("the current executor turn's outcome is uncertain");
		if (state.sessionStop) conflicts.push("a stop landed before any run record existed; further work is refused in this session");
		const pending = controller.pending;
		if (pending && !controller.uncertain) conflicts.push(`a pending ${pending.action} request is retained (${pending.requestId})`);
		const stopped = state.activeRun?.stopped;
		if (stopped) conflicts.push(`run ${state.activeRun?.runId ?? "?"} was stopped (${stopped.kind ?? "operator"} at ${stopped.at})`);
		const foreign = owned !== undefined && (canonicalWorkspace === undefined || owned.owner.workspace !== canonicalWorkspace || owned.owner.supervisorId !== sessionId);
		if (foreign && owned) conflicts.push(`another session owns this workspace (run ${owned.runId}, owner ${owned.owner.harness}:${owned.owner.supervisorId})`);
		// When the registry already exists, the authoritative recovery listing
		// is safe (it creates nothing new). On a machine that never ran Fusion,
		// the doctor reads the run files directly instead: the default report
		// must not create ownership storage. A listed-but-unproven run is
		// labeled as such either way.
		let interrupted: FusionRun[] = [];
		let runListProblem: string | undefined;
		if (ownershipProbe.initialized) {
			try { interrupted = await unresolvedRuns(ctx.cwd); }
			catch (error) { runListProblem = error instanceof Error ? error.message : String(error); }
		} else {
			try {
				interrupted = (await listRuns(runsDir(getAgentDir()), ctx.cwd)).filter((run) => run.status === "running" || run.status === "interrupted").map((run) => ({ ...run, status: "interrupted" as const }));
			} catch (error) { runListProblem = error instanceof Error ? error.message : String(error); }
		}
		if (runListProblem) conflicts.push(`interrupted runs could not be listed: ${runListProblem}`);
		for (const run of interrupted.slice(0, 4)) {
			conflicts.push(`run ${run.runId} is interrupted${run.pending ? ` (pending ${run.pending.action})` : ""}${!ownershipProbe.initialized ? "; the ownership registry does not exist yet, so it cannot be proven settled" : ""}`);
		}
		// A listed run that needs the durable backend cannot reattach without
		// it; naming the unavailability here saves the operator a failing
		// /fusion-resume. The probe is read-only (the durable harness opens
		// lazily, on first executor use).
		const needsDurable = interrupted.some((run) => run.backend === "durable");
		let durableForRuns: ExecutorBackend | undefined;
		if (needsDurable) {
			durableForRuns = await loadDurableBackend();
			if (durableForRuns === undefined) conflicts.push(`an interrupted run needs the Pi durable backend for reattachment, which is unavailable${durableUnavailable ? ` (${durableUnavailable})` : ""}`);
		}
		let view: PiRecoveryView;
		if (foreign && owned) view = piForeignRecovery(owned);
		else if (owned && !state.activeRun && !workspaceLease) view = piRecoveryView(owned);
		else if (!owned && !state.activeRun && !workspaceLease && interrupted.length > 0) {
			// A listed run this session has not attached to derives the same
			// route a fresh instance would after a restart: from the run's own
			// backend capabilities, so an unavailable durable backend routes to
			// operator resolution instead of a doomed reattachment.
			const run = interrupted[0];
			const workspaceForRun = canonicalWorkspace ?? run.cwd;
			try {
				const manifest = translatePiRun({ ...run, cwd: workspaceForRun }, { harness: "pi", supervisorId: sessionId, workspace: workspaceForRun }, piStopCapabilities(needsDurable && durableForRuns === undefined ? "session" : run.backend));
				view = piRecoveryView(manifest);
			} catch { view = piRecoveryView(); }
		} else view = piRecoveryView();

		return {
			harness: "pi",
			fusionVersion,
			...(hostVersion !== undefined ? { hostVersion } : {}),
			mode: {
				enabled: state.modeEnabled,
				kind: "Fusion mode",
				hint: state.modeEnabled
					? "supervisor tools stay available for ordinary prompts; /fusion always starts a run"
					: "supervisor tools hide between runs; /fusion or /fusion-mode on starts work",
			},
			tools: {
				expected: expectedTools,
				registered: registeredTools,
				...(gatedTools.length > 0 ? { gated: gatedTools, gatedNote: "visible when a run is active or Fusion mode is on" } : {}),
			},
			agents: {
				kind: "not-applicable",
				note: "this host runs the executor and scout as Fusion child sessions; there are no named host agents for Fusion",
			},
			models: {
				catalogAvailable: catalogProblem === undefined && catalog.length > 0,
				...(catalogProblem ? { catalogProblem } : catalog.length === 0 ? { catalogProblem: "the host model catalog has no available models", catalogFix: "check the host's model configuration and provider auth (Pi /model or models.json); Fusion cannot validate any model without the catalog" } : {}),
				facts: modelFacts,
				authProbe: "local",
				authProbeDetail: authReadable
					? "This host validates credential configuration locally (no network, no model request)."
					: "This host's registry does not expose a local auth status on this runtime; credential posture is unobservable without a model request.",
			},
			backend: await (async (): Promise<DoctorFacts["backend"]> => {
				const configured = state.activeRun?.backend ?? state.executorBackend;
				const capabilities = piStopCapabilities(configured);
				if (configured !== "durable") {
					return {
						configured: `Pi ${configured} backend`,
						capabilities,
						available: true,
						note: "an interrupted session turn cannot reattach; durable execution and exact scout limits are durable-backend features",
					};
				}
				const durable = await loadDurableBackend();
				return {
					configured: "Pi durable backend",
					capabilities,
					available: durable !== undefined,
					...(durable === undefined && durableUnavailable ? { problem: durableUnavailable } : {}),
				};
			})(),
			ownership: {
				directory: ownershipProbe.directory,
				ready: ownershipProbe.ready,
				initialized: ownershipProbe.initialized,
				...(ownershipProbe.entries !== undefined ? { entries: ownershipProbe.entries } : {}),
				...(ownershipProbe.problem ? { problem: ownershipProbe.problem } : {}),
				...(ownershipProbe.fix ? { fix: ownershipProbe.fix } : {}),
				...(ownershipOverride ? { overrideNote: ownershipOverride } : {}),
			},
			recovery: {
				conflicts,
				guidance: { line: view.line, action: view.guidance.action, owed: isRecoveryOwed(view.guidance.action) },
			},
		};
	}

	pi.registerCommand("fusion-stop", {
		description: "Stop the current Fusion run — executor and scouts — immediately, without waiting for the supervisor",
		handler: async (args, ctx) => {
			const outcome = await stopCurrentRun(ctx, args?.trim() ? args.trim() : undefined);
			ctx.ui.notify(outcome.text, outcome.stopped ? "info" : "error");
		},
	});

	pi.registerCommand("fusion", {
		description: "Run a task through the Fusion supervisor/executor protocol",
		handler: async (args, ctx) => {
			if (changingMode) { ctx.ui.notify("Fusion mode change is in progress.", "error"); return; }
			if (resolvingRun) { ctx.ui.notify("Fusion recovery resolution is in progress.", "error"); return; }
			if (controller.uncertain) { ctx.ui.notify("Fusion has an uncertain executor turn. Use /fusion-resume or inspect the interrupted run before continuing.", "error"); return; }
			if ((await unresolvedRuns(ctx.cwd)).length > 0) { ctx.ui.notify("An interrupted Fusion run requires recovery. Use /fusion-resume or /fusion-resolve.", "error"); return; }
			if (!ctx.hasUI) {
				ctx.ui.notify("Fusion requires a dialog-capable UI.", "error");
				return;
			}
			await ctx.waitForIdle();
			let supervisor = state.supervisorModel;
			let executor = state.executorModel;
			if (!supervisor || !executor) {
				const pair = await configureModels(ctx);
				if (!pair) {
					ctx.ui.notify("Fusion cancelled.", "info");
					return;
				}
				supervisor = pair.supervisor;
				executor = pair.executor;
			}
			let task = args.trim();
			if (!task) {
				task = (await ctx.ui.editor("Fusion task"))?.trim() ?? "";
				if (!task) {
					ctx.ui.notify("Fusion cancelled: no task provided.", "info");
					return;
				}
			}
			const modelSet = await pi.setModel(supervisor);
			if (!modelSet) {
				ctx.ui.notify(
					`Cannot use ${modelLabel(supervisor)} as supervisor: no credentials configured for ${supervisor.provider}.`,
					"error",
				);
				return;
			}
			const unresolved = await unresolvedRuns(ctx.cwd);
			if (changingMode) { ctx.ui.notify("Fusion mode change is in progress.", "error"); return; }
			if (resolvingRun || unresolved.length > 0) { ctx.ui.notify("An interrupted Fusion run requires recovery. Use /fusion-resume or /fusion-resolve.", "error"); return; }
			applySupervisorThinking(ctx, supervisor, state.supervisorThinking);
			startRun(ctx, task);
			pi.sendUserMessage(buildSupervisorPrompt(task, modelLabel(executor)));
		},
	});

	pi.registerCommand("fusion-config", {
		description: "Show, list, or select Fusion models [show | list [filter] | supervisor|executor <provider>/<model> [thinking] | scout executor|supervisor]",
		handler: async (args, ctx) => {
			if (changingMode) { ctx.ui.notify("Fusion mode change is in progress.", "error"); return; }
			if (controller.uncertain) { ctx.ui.notify("Fusion has an uncertain executor turn; configuration is locked until recovery.", "error"); return; }
			const notify = (text: string, level: "info" | "error" = "info"): void => ctx.ui.notify(text, level);
			const tokens = (args ?? "").trim().split(/\s+/).filter(Boolean);
			if (tokens.length === 0 || tokens[0] === "show") {
				// Read-only: never opens a dialog, so there is always a way to
				// inspect the configuration without entering the selection chain.
				const budget = budgetPolicy();
				notify(
					`Fusion mode ${state.modeEnabled ? "enabled" : "disabled"} | supervisor ${state.supervisorModel ? `${modelLabel(state.supervisorModel)} (${priceText(state.supervisorModel)}, thinking ${state.supervisorThinking})` : "none"} | executor ${state.executorModel ? `${modelLabel(state.executorModel)} (${priceText(state.executorModel)}, thinking ${state.executorThinking}, scout thinking ${state.scoutThinking})` : "none"} | scout model ${state.scoutModel} | backend ${state.executorBackend} | budget ${budget ? "configured" : "unlimited"} | cohort ${RECENT_MODEL_COHORT}`,
					"info",
				);
				notify("Selection: /fusion-config list [filter] | /fusion-config supervisor|executor <provider>/<model> [thinking] | /fusion-config select (interactive dialogs) — /fusion-mode also selects when models are unset.", "info");
				return;
			}
			if (tokens[0] === "list") {
				const needle = tokens.slice(1).join(" ").toLowerCase();
				const catalog = collectModels(ctx);
				const matched = catalog.filter((model) => !needle || `${model.provider}/${model.id}`.toLowerCase().includes(needle) || model.name.toLowerCase().includes(needle));
				const shown = matched.slice(0, 40);
				if (shown.length === 0) { notify(`No catalog models match${needle ? ` "${needle}"` : ""}.`, "error"); return; }
				for (const model of shown) {
					const tiers = [isRecentModel(model) && isModelInTier(model, "supervisor") ? "supervisor" : undefined, isRecentModel(model) && isModelInTier(model, "executor") ? "executor" : undefined].filter(Boolean).join("+");
					notify(`${model.provider}/${model.id} — ${priceText(model)}${tiers ? ` [${tiers}]` : ""}`, "info");
				}
				if (matched.length > shown.length) notify(`…and ${matched.length - shown.length} more; narrow the filter.`, "info");
				notify(`${matched.length} match${matched.length === 1 ? "" : "es"} (tier tags reflect the ${RECENT_MODEL_COHORT} cohort).`, "info");
				return;
			}
			if (tokens[0] === "select") {
				if (!ctx.hasUI) { notify("Interactive model selection requires a dialog-capable UI.", "error"); return; }
				await ctx.waitForIdle();
				const pair = await configureModels(ctx);
				if (!pair) { notify("Fusion configuration cancelled.", "info"); return; }
				notify(
					`Fusion configured. Supervisor ${pair.supervisorLabel} (${priceText(pair.supervisor)}, thinking ${pair.supervisorThinking}), executor ${pair.executorLabel} (${priceText(pair.executor)}, thinking ${pair.executorThinking}), scout thinking ${pair.scoutThinking}, backend ${state.executorBackend}. Recent cohort ${RECENT_MODEL_COHORT}.`,
					"info",
				);
				return;
			}
			if (tokens[0] === "supervisor" || tokens[0] === "executor") {
				const role = tokens[0] as "supervisor" | "executor";
				const spec = tokens[1];
				if (!spec) { notify(`Provide a model: /fusion-config ${role} <provider>/<model> [thinking].`, "error"); return; }
				const slash = spec.indexOf("/");
				if (slash <= 0 || slash >= spec.length - 1) { notify("A model selection must be <provider>/<model> (split on the first slash; model IDs may contain slashes).", "error"); return; }
				const provider = spec.slice(0, slash);
				const modelId = spec.slice(slash + 1);
				const model = collectModels(ctx).find((candidate) => candidate.provider === provider && candidate.id === modelId);
				if (!model) {
					const known = [...new Set(collectModels(ctx).map((candidate) => candidate.provider))].sort().slice(0, 12).join(", ");
					notify(`"${provider}/${modelId}" is not in this Pi session's model catalog${known ? ` (known providers: ${known})` : ""}. Run /fusion-config list for choices.`, "error");
					return;
				}
				if (!isRecentModel(model) || !isModelInTier(model, role)) {
					notify(
						role === "supervisor"
							? `${provider}/${modelId} is not a supervisor-tier model: the ${RECENT_MODEL_COHORT} cohort requires output pricing at or above $${FUSION_OUTPUT_PRICE_THRESHOLD}/M for the supervisor.`
							: `${provider}/${modelId} is not an executor-tier model: the ${RECENT_MODEL_COHORT} cohort requires output pricing at or below $${FUSION_OUTPUT_PRICE_THRESHOLD}/M for the executor.`,
						"error",
					);
					return;
				}
				const levels = orderThinkingLevels(getSupportedThinkingLevels(model));
				let thinking: ThinkingLevel;
				if (tokens[2] !== undefined) {
					const requested = tokens[2].toLowerCase();
					const level = levels.find((candidate) => candidate === requested);
					if (!level) { notify(`"${provider}/${modelId}" supports thinking levels: ${levels.join(", ")}.`, "error"); return; }
					thinking = level;
				} else {
					thinking = defaultThinkingLevel(getSupportedThinkingLevels(model));
				}
				// Delegations and resets share the same guard: never replace a
				// worker's model or dispose its handle under active work.
				const mutationGuard = controller.resetError();
				if (mutationGuard) { notify(`${mutationGuard} Configuration is locked until recovery.`, "error"); return; }
				if (role === "supervisor") {
					state.supervisorModel = model;
					state.supervisorLabel = modelLabel(model);
					state.supervisorThinking = thinking;
					if (state.modeEnabled) {
						const modelSet = await pi.setModel(model);
						if (!modelSet) notify(`Cannot use ${modelLabel(model)} as supervisor: no credentials configured for ${model.provider}.`, "error");
						else state.supervisorThinking = applySupervisorThinking(ctx, model, thinking);
					}
					notify(`Fusion supervisor set to ${modelLabel(model)} (${priceText(model)}, thinking ${state.supervisorThinking}).`, "info");
				} else {
					const previous = state.executorModel;
					const previousThinking = state.executorThinking;
					state.executorModel = model;
					state.executorLabel = modelLabel(model);
					state.executorThinking = thinking;
					state.scoutThinking = scoutDefaultThinkingLevel(getSupportedThinkingLevels(model));
					if (previous !== model || previousThinking !== thinking) disposeExecutor();
					warmExecutor(ctx);
					notify(`Fusion executor set to ${modelLabel(model)} (${priceText(model)}, thinking ${thinking}); scout thinking ${state.scoutThinking}.`, "info");
				}
				updateWidget(ctx);
				return;
			}
			if (tokens[0] === "scout") {
				const setting = parseScoutModelSetting(tokens[1]);
				if (!setting || tokens.length > 2) { notify("Usage: /fusion-config scout executor|supervisor. The scout's thinking follows /fusion-config executor.", "error"); return; }
				state.scoutModel = setting;
				notify(`Fusion scout runs on the ${setting}'s model${setting === "supervisor" ? " for every call: scouting costs more" : " (the supervisor can still escalate one call per run)"}.`, "info");
				updateWidget(ctx);
				return;
			}
			notify("Unknown /fusion-config action. Use: show | list [filter] | select | supervisor <provider>/<model> [thinking] | executor <provider>/<model> [thinking].", "error");
		},
	});

	pi.registerCommand("fusion-budget", {
		description: "Show or set Fusion run limits: active time, observed spend, provider token ceilings",
		handler: async (args, ctx) => {
			if (changingMode || resolvingRun) { ctx.ui.notify("Fusion is busy; mode changes are locked.", "error"); return; }
			const notify = (text: string, level: "info" | "error" = "info"): void => ctx.ui.notify(text, level);
			const parseDuration = (raw: string): number | undefined => {
				const match = /^(\d+)(ms|s|m|h)?$/.exec(raw);
				if (!match) return undefined;
				const value = Number(match[1]);
				const unit = match[2] ?? "ms";
				return value * (unit === "ms" ? 1 : unit === "s" ? 1000 : unit === "m" ? 60_000 : 3_600_000);
			};
			const working = (): { policy: RunControlPolicy; runScoped: boolean } => {
				const runScoped = !!state.activeRun;
				return { policy: structuredClone(state.activeRun?.policy ?? state.budgetPolicy ?? { version: 1 }), runScoped };
			};
			const commit = async (policy: RunControlPolicy | undefined, runScoped: boolean): Promise<void> => {
				// Validate through the shared fail-closed reader before storing.
				if (policy) readRunControlPolicy(policy);
				if (runScoped && state.activeRun) {
					if (policy) state.activeRun.policy = policy;
					else delete state.activeRun.policy;
					await persistRunCritical();
				} else {
					state.budgetPolicy = policy;
				}
			};
			const tokens = (args ?? "").trim().split(/\s+/).filter(Boolean);
			if (tokens.length === 0 || tokens[0] === "show") {
				for (const line of describeRunBudget(budgetPolicy(), budgetConsumed(), { observableRoles: budgetObservableRoles })) notify(line);
				notify("Set limits: /fusion-budget time 30m | cost 5 | token <provider> <tokens> | clear time|cost|token <provider>|all | continue (waive one unknown-budget block).");
				return;
			}
			const action = tokens[0];
			const { policy, runScoped } = working();
			if (action === "time" || action === "cost") {
				const value = tokens[1] !== undefined ? (action === "time" ? parseDuration(tokens[1]) : Number(tokens[1])) : undefined;
				if (value === undefined || !Number.isFinite(value) || value <= 0) { notify(`Provide a positive ${action === "time" ? "duration like 30m" : "dollar amount"}.`, "error"); return; }
				if (action === "time") policy.activeTimeLimitMs = Math.round(value);
				else policy.observedCostLimit = value;
				await commit(policy, runScoped);
				notify(`Fusion run limit set for ${runScoped ? "this run" : "the next run"}: ${action} ${action === "time" ? formatDuration(policy.activeTimeLimitMs!) : `$${policy.observedCostLimit}`} (observed accounting, not a strict ceiling).`);
				return;
			}
			if (action === "token") {
				const provider = tokens[1];
				const count = tokens[2] !== undefined ? Number(tokens[2]) : undefined;
				if (!provider || count === undefined || !Number.isFinite(count) || count <= 0) { notify("Provide a provider and a positive token count: /fusion-budget token <provider> <tokens>.", "error"); return; }
				policy.providerTokenCeilings = { ...policy.providerTokenCeilings, [provider]: Math.round(count) };
				await commit(policy, runScoped);
				notify(`Fusion run limit set for ${runScoped ? "this run" : "the next run"}: tokens ${provider} ≤ ${Math.round(count).toLocaleString("en-US")}.`);
				return;
			}
			if (action === "clear") {
				const target = tokens[1];
				if (target === "time") delete policy.activeTimeLimitMs;
				else if (target === "cost") delete policy.observedCostLimit;
				else if (target === "token" && tokens[2]) { const ceilings = { ...policy.providerTokenCeilings }; delete ceilings[tokens[2]]; policy.providerTokenCeilings = Object.keys(ceilings).length > 0 ? ceilings : undefined; }
				else if (target === "all") { delete policy.activeTimeLimitMs; delete policy.observedCostLimit; delete policy.providerTokenCeilings; }
				else { notify("Clear what? /fusion-budget clear time|cost|token <provider>|all.", "error"); return; }
				const empty = policy.activeTimeLimitMs === undefined && policy.observedCostLimit === undefined && policy.providerTokenCeilings === undefined;
				await commit(empty ? undefined : policy, runScoped);
				notify(`Fusion run limit cleared (${target}) for ${runScoped ? "this run" : "the next run"}${empty ? "; no limits remain" : ""}.`);
				return;
			}
			if (action === "continue") {
				// The explicit continue: one admission may proceed past an
				// unknown budget; the waiver is consumed by the next gate.
				// It works in the scout-only phase too (the session budget
				// carries it into the run record when one materializes).
				budgetConsumed().unknownWaiver = true;
				await persistRunCritical();
				notify("Fusion run budget: one admission will proceed despite incomplete cost readings; the block returns afterwards unless readings become complete.");
				return;
			}
			notify("Unknown /fusion-budget action. Use: show | time <duration> | cost <dollars> | token <provider> <tokens> | clear time|cost|token <provider>|all | continue.", "error");
		},
	});

	pi.registerCommand("fusion-mode", {
		description: "Toggle Fusion mode for ordinary interactive prompts [on | off]",
		handler: async (args, ctx) => {
			const request = (args ?? "").trim().toLowerCase();
			if (request && request !== "on" && request !== "off") { ctx.ui.notify("Usage: /fusion-mode [on | off]; bare /fusion-mode toggles.", "error"); return; }
			if (changingMode || resolvingRun) { ctx.ui.notify("Fusion is busy; mode changes are locked.", "error"); return; }
			const modeError = controller.resetError();
			if (modeError) { ctx.ui.notify(`${modeError} Mode changes are locked.`, "error"); return; }
			// An explicit off always has a deterministic path: the command can
			// never trap the user in the selection dialogs when they asked to
			// turn Fusion off, even when no models are configured yet. The
			// toggle's off side shares the same path.
			const turnOff = async (): Promise<void> => {
				changingMode = true;
				try {
					state.modeEnabled = false;
					controller.deactivate();
					syncFusionTools();
					state.supervisorUsage = createEmptyUsage();
					state.executorUsage = createEmptyUsage();
					state.executorTranscript = [];
					state.scoutMs = 0;
					state.scoutUsage = createEmptyUsage();
					// Mode off resets the session's fusion state like the other
					// counters above: a scout-only budget must not gate the
					// next session's work, and the wait observation is disposed
					// with the deactivated run (R3).
					state.sessionBudget = undefined;
					clearRunWait();
					disarmBudgetTimer();
					disposeExecutor();
					ctx.ui.setWidget(WIDGET_KEY, undefined);
					ctx.ui.notify("Fusion mode disabled.", "info");
				} finally { changingMode = false; }
			};
			if (request === "off") {
				if (!state.modeEnabled) { ctx.ui.notify("Fusion mode is already off.", "info"); return; }
				await turnOff();
				return;
			}
			if (state.modeEnabled) { await turnOff(); return; }
			if (!ctx.hasUI) {
				ctx.ui.notify("Fusion mode requires a dialog-capable UI; configure models with /fusion-config <provider>/<model> first.", "error");
				return;
			}
			changingMode = true;
			try {
				let supervisor = state.supervisorModel;
				let executor = state.executorModel;
				if (!supervisor || !executor) {
					const pair = await configureModels(ctx);
					if (!pair) {
						ctx.ui.notify("Fusion mode not enabled. Configure without dialogs: /fusion-config supervisor|executor <provider>/<model>.", "info");
						return;
					}
					supervisor = pair.supervisor;
					executor = pair.executor;
				}
				const modelSet = await pi.setModel(supervisor);
				if (!modelSet) {
					ctx.ui.notify(
						`Cannot use ${modelLabel(supervisor)} as supervisor: no credentials configured for ${supervisor.provider}.`,
						"error",
					);
					return;
				}
				state.supervisorThinking = applySupervisorThinking(ctx, supervisor, state.supervisorThinking);
				state.modeEnabled = true;
				syncFusionTools();
				controller.setPhase("idle");
				updateWidget(ctx);
				ctx.ui.notify(
					`Fusion mode enabled. Supervisor ${modelLabel(supervisor)} (thinking ${state.supervisorThinking}), executor ${modelLabel(executor)} (thinking ${state.executorThinking}).`,
					"info",
				);
			} finally { changingMode = false; }
		},
	});

	pi.registerCommand("fusion-status", {
		description: "Show Fusion mode status",
		handler: async (_args, ctx) => {
			const mode = state.modeEnabled ? "enabled" : "disabled";
			const supervisor = state.supervisorModel
				? `${modelLabel(state.supervisorModel)} (${priceText(state.supervisorModel)}, thinking ${state.supervisorThinking})`
				: "none";
			const executor = state.executorModel
				? `${modelLabel(state.executorModel)} (${priceText(state.executorModel)}, thinking ${state.executorThinking})`
				: "none";
			const lastTimings = state.lastTimings
				? ` | last timing ready ${state.lastTimings.readyMs ?? "-"}ms, first event ${state.lastTimings.firstEventMs ?? "-"}ms, total ${state.lastTimings.totalMs ?? "-"}ms`
				: "";
			const owned = workspaceLease?.manifest ?? (await (await registry()).inspect(await canonical(ctx.cwd)))?.manifest;
			const ownership = owned ? ` | owner ${owned.owner.harness}:${owned.owner.supervisorId} | run ${owned.runId} | recovery ${owned.recovery}${owned.pending ? ` | pending ${owned.pending.action}:${owned.pending.requestId}` : ""}` : "";
			const stopped = state.activeRun?.stopped ? ` | stopped ${state.activeRun.stopped.at}${state.activeRun.stopped.kind === "policy" ? " (policy)" : ""}${state.activeRun.stopped.reason ? ` (${state.activeRun.stopped.reason})` : ""}` : "";
			// R4 guided recovery: the one recommended action and its reason,
			// derived from the same facts the widget and the stop recap use.
			const canonicalWorkspace = await canonical(ctx.cwd).catch(() => undefined);
			if (canonicalWorkspace !== undefined) recoveryWorkspace ??= canonicalWorkspace;
			const sessionId = ctx.sessionManager.getSessionId();
			const foreign = owned !== undefined && (canonicalWorkspace === undefined || owned.owner.workspace !== canonicalWorkspace || owned.owner.supervisorId !== sessionId);
			const recoveryView = foreign && owned ? piForeignRecovery(owned) : owned && !state.activeRun && !workspaceLease ? piRecoveryView(owned) : piRecoveryView();
			const recoverySegment = isRecoveryOwed(recoveryView.guidance.action) || piStopFacts() ? ` | ${recoveryView.line}` : "";
			const budgetDecision = evaluateBudget();
			const budget = ` | budget ${budgetDecision.status} | active ${formatDuration(budgetConsumed()?.activeMs ?? 0)} | policy ${budgetPolicy() ? "configured" : "unlimited"}`;
			// R3 waiting/blocked presentation. Executor-child waits and executor
			// questions are not observable on this host (executor sessions run
			// without host permission gates and have no UI); supervisor-session
			// prompts are observed while a run is active.
			const waiting = runWaitLine() ? ` | ${runWaitLine()}` : "";
			const waitCapability = " | executor waits: not observable on this host (executor sessions have no host permission gates or UI); supervisor-session prompts are observed while a run is active";
			ctx.ui.notify(
				`Fusion mode ${mode} | cohort ${RECENT_MODEL_COHORT} | supervisor ${supervisor} | executor ${executor} | phase ${state.phase} | revisions ${state.revisions}/${MAX_REVISIONS} | final fix ${state.finalFixUsed ? 1 : 0}/${MAX_FINAL_FIXES} | scout calls ${state.scoutCalls}/${MAX_SCOUT_CALLS} (supervisor ${state.supervisorScoutCalls ?? 0}/${MAX_SUPERVISOR_SCOUT_CALLS}) | scout model ${state.scoutModel} | scout thinking ${state.scoutThinking} | scout usage ${formatUsageSummary(state.scoutUsage)} | supervisor usage ${formatUsageSummary(state.supervisorUsage)} | executor usage ${formatUsageSummary(state.executorUsage)} | executor activity ${state.executorActivity ?? "-"} | backend ${state.executorBackend}${controller.uncertain ? " | executor outcome uncertain" : ""}${stopped}${budget}${waiting}${waitCapability}${ownership}${recoverySegment}${lastTimings}`,
				"info",
			);
		},
	});

	pi.registerCommand("fusion-stats", {
		description: "Show Fusion run metrics for this directory",
		handler: async (args, ctx) => {
			const parsed = Number.parseInt(args.trim(), 10);
			const limit = Number.isFinite(parsed) && parsed > 0 ? parsed : 10;
			const runs = await listRuns(runsDir(getAgentDir()), ctx.cwd);
			ctx.ui.notify(formatRunStats(runs, limit), "info");
		},
	});

	pi.registerCommand("fusion-doctor", {
		description: "Diagnose Fusion locally (read-only): versions, mode, tools, models, backend, ownership storage, recovery conflicts [auth]",
		handler: async (args, ctx) => {
			const request = (args ?? "").trim().toLowerCase();
			if (request && request !== "auth") { ctx.ui.notify("Usage: /fusion-doctor [auth]. Default diagnostics are local, read-only, and never make a model call.", "error"); return; }
			const facts = await piDoctorFacts(ctx, request === "auth");
			const report = buildDoctorReport(facts);
			for (const line of describeDoctorReport(report)) ctx.ui.notify(line, line.startsWith("FAIL") || line.startsWith("warn") ? "error" : "info");
			// The explicit authentication probe is a separate action: it adds the
			// local credential posture and the honest statement of what this host
			// can validate locally — never a network or model request.
			if (request === "auth") for (const line of describeDoctorAuth(facts)) ctx.ui.notify(line, "info");
		},
	});

	pi.registerCommand("fusion-resume", {
		description: "Resume an interrupted Fusion run",
		handler: async (_args, ctx) => {
			if (changingMode) { ctx.ui.notify("Fusion mode change is in progress.", "error"); return; }
			if (resolvingRun) { ctx.ui.notify("Fusion recovery resolution is in progress.", "error"); return; }
			resolvingRun = true;
			try {
				if (!ctx.hasUI) {
					ctx.ui.notify("Fusion resume requires a dialog-capable UI.", "error");
					return;
				}
				await ctx.waitForIdle();
				const interrupted = (await unresolvedRuns(ctx.cwd)).filter((run) => run.status === "interrupted");
				if (interrupted.length === 0) {
					// R4: when the shared derivation still owes recovery while no
					// run is listable, surface the derived action instead of a
					// bare "none" — the facts and the run list must not disagree.
					if (recoveryWorkspaceReady() === undefined) { try { recoveryWorkspace = await canonical(ctx.cwd); } catch { recoveryWorkspace = ""; } }
					const view = piRecoveryView();
					if (isRecoveryOwed(view.guidance.action)) ctx.ui.notify(view.line, "error");
					else ctx.ui.notify("No interrupted Fusion runs for this directory.", "info");
					return;
				}
				const options = interrupted.map(
					(run) => `${new Date(run.updatedAt).toLocaleString()} ${truncateInline(run.task, 60)}`,
				);
				const choice = await selectScrollableOption(ctx, "Resume interrupted Fusion run", options);
				if (choice === undefined) return;
				const run = interrupted[options.indexOf(choice)];
				if (interrupted.length > 1) { ctx.ui.notify("Multiple interrupted runs require manual resolution before automatic recovery.", "error"); return; }
				if (controller.uncertain && state.activeRun?.runId !== run.runId) {
					ctx.ui.notify("Cannot resume a different run while the current executor outcome is uncertain.", "error");
					return;
				}
				if (run.backend !== "durable") {
					ctx.ui.notify("The Pi session backend cannot reattach to an interrupted turn. Inspect its session and working tree, then use /fusion-resolve.", "error");
					return;
				}
				if (!run.pending || typeof run.pending.requestId !== "string" || !run.pending.requestId || !["execute", "revise", "final_fix"].includes(run.pending.action)) {
					ctx.ui.notify("The interrupted run has no valid original request ID. Inspect it and use /fusion-resolve after confirming the worker has stopped.", "error");
					return;
				}
				if (run.backend === "durable") {
					if (run.conversationId === undefined) {
						ctx.ui.notify(
							"Cannot resume: the interrupted durable run has no conversation id.",
							"error",
						);
						return;
					}
					const durable = await loadDurableBackend();
					if (durable === undefined) {
						ctx.ui.notify(
							`Cannot resume: Pi Durable backend unavailable${durableUnavailable ? ` (${durableUnavailable})` : ""}.`,
							"error",
						);
						return;
					}
					if (!controller.canReopen(durable.capabilities)) {
						ctx.ui.notify("Cannot resume: the executor transcript cannot be reopened.", "error");
						return;
					}
					const model =
						ctx.modelRegistry.find(run.executor.provider, run.executor.modelId) ??
						state.executorModel;
					if (!model) {
						ctx.ui.notify("Cannot resume: the executor model is unavailable.", "error");
						return;
					}
					let handle: ExecutorHandle;
					try {
						const existingOwner = await (await registry()).inspect(await canonical(ctx.cwd));
						if (!existingOwner && !run.manifest) {
							if (!ctx.hasUI || !await ctx.ui.confirm("Recover legacy Fusion run", "Have you verified that no other Fusion supervisor is coordinating this run? Its legacy record predates shared workspace ownership.")) {
								ctx.ui.notify("Legacy recovery requires confirming that no other supervisor is coordinating the run.", "error");
								return;
							}
						}
						await claimWorkspace(ctx, run);
						handle = await durable.openExecutor(
							{ cwd: ctx.cwd, model, thinking: run.executor.thinking },
							String(run.conversationId),
						);
					} catch (error) {
						const message = error instanceof Error ? error.message : String(error);
						ctx.ui.notify(`Cannot resume Fusion run: ${message}`, "error");
						return;
					}
					disposeExecutor();
					state.executorHandle = handle;
					state.executorBackend = "durable";
					state.executorSessionBackend = "durable";
					state.executorSessionModel = model;
					state.executorSessionThinking = run.executor.thinking;
					state.executorModel = model;
					state.executorLabel = run.executor.label;
					state.executorThinking = run.executor.thinking;
					controller.restore(run, true);
					controller.setPending(run.pending);
					controller.setUncertain(true);
					state.executorUsed = true;
					state.runId = run.runId;
					state.runStartedAt = run.metrics?.startedAt;
					state.activeRun = run;
					syncFusionTools();
					setPhase(ctx, "executing");
					ctx.ui.notify(`Resumed interrupted Fusion run ${run.runId}.`, "info");
					pi.sendUserMessage(
						`The Fusion executor run was interrupted. Original task:\n${state.originalTask}\n\nCall fusion_delegate with action "resume" (brief: "resume") to look up and wait for the original durable submission. If matching evidence is unavailable, the run remains locked. Review the full working tree, then continue the protocol and the final acceptance audit.`,
					);
					return;
				}
			} finally { resolvingRun = false; }
		},
	});

	pi.registerCommand("fusion-resolve", {
		description: "Manually resolve an interrupted run after verifying its worker has stopped",
		handler: async (_args, ctx) => {
			if (changingMode) { ctx.ui.notify("Fusion mode change is in progress.", "error"); return; }
			if (!ctx.hasUI) { ctx.ui.notify("Fusion resolution requires a dialog-capable UI.", "error"); return; }
			if (resolvingRun || state.delegating) { ctx.ui.notify("Fusion is busy.", "error"); return; }
			resolvingRun = true;
			try {
				await ctx.waitForIdle();
				const interrupted = (await unresolvedRuns(ctx.cwd)).filter((run) => run.status === "interrupted");
				if (!interrupted.length) { ctx.ui.notify("No interrupted Fusion runs for this directory.", "info"); return; }
				const labels = interrupted.map((run) => `${run.runId} ${truncateInline(run.task, 60)}`);
				const choice = await selectScrollableOption(ctx, "Resolve interrupted Fusion run", labels);
				if (choice === undefined) return;
				const run = interrupted[labels.indexOf(choice)];
				const confirmed = await ctx.ui.confirm("Resolve interrupted Fusion run", "Have you verified that this executor and its commands have stopped, and inspected the working tree? Fusion cannot verify this automatically.");
				if (!confirmed) return;
				await claimWorkspace(ctx, run, true);
				run.status = "failed";
				run.manualResolution = { at: new Date().toISOString() };
				await runWrites;
				const prior = workspaceLease!.manifest;
				run.manifest = { ...prior, recovery: "settled", pending: undefined, state: { ...prior.state, delegating: false, phase: "failed" }, operatorResolution: { at: run.manualResolution.at, pending: prior.pending } };
				await workspaceLease!.save(run.manifest);
				await writeRun(runsDir(getAgentDir()), run);
				await workspaceLease!.release(); workspaceLease = undefined;
				if (state.activeRun?.runId === run.runId) {
					controller.clearPending();
					controller.setUncertain(false);
					controller.clear();
					disposeExecutor();
					state.activeRun = undefined;
					state.runId = undefined;
					syncFusionTools();
					// The recovery facts changed (explicit resolution): the
					// widget's recovery line is disposed with the run.
					updateWidget(ctx);
				}
				ctx.ui.notify(`Resolved interrupted Fusion run ${run.runId}; its transcript and pending metadata were retained.`, "info");
			} catch (error) {
				ctx.ui.notify(`Cannot resolve Fusion run: ${error instanceof Error ? error.message : String(error)}`, "error");
			} finally { resolvingRun = false; }
		},
	});

	pi.registerCommand("fusion-clean", {
		description: "Dispose executor context and clear Fusion run state",
		handler: async (_args, ctx) => {
			await ctx.waitForIdle();
			const resetError = controller.resetError();
			if (resetError) { ctx.ui.notify(resetError, "error"); return; }
			if (state.activeRun) {
				state.activeRun.status = "done";
				try {
					await persistRunCritical();
					await workspaceLease?.release(); workspaceLease = undefined;
				} catch (error) { ctx.ui.notify(`Cannot clean Fusion: ${String(error)}`, "error"); return; }
				state.activeRun = undefined;
				state.runId = undefined;
			} else if (workspaceLease) {
				// A settled lease adopted at startup from a previous process: release it.
				if (workspaceLease.manifest.recovery !== "settled") {
					ctx.ui.notify("Completed Fusion cleanup requires settled ownership; the retained record has an unsettled request. Reconcile or explicitly resolve it first.", "error");
					return;
				}
				try {
					await workspaceLease.release(); workspaceLease = undefined;
				} catch (error) { ctx.ui.notify(`Cannot clean Fusion: ${String(error)}`, "error"); return; }
			} else {
				// A prior process's settled ownership is releasable from any fresh
				// session, without adopting it: exact workspace, terminal recovery,
				// and the claim's token guard guarantee the row is not live work.
				const workspace = await canonical(ctx.cwd).catch((error) => { ctx.ui.notify(`Cannot clean Fusion: ${String(error)}`, "error"); return undefined; });
				if (!workspace) return;
				let owned: { token: string; manifest: RunManifest } | undefined;
				try {
					owned = await (await registry()).inspect(workspace);
				} catch (error) { ctx.ui.notify(`Cannot clean Fusion: ${String(error)}`, "error"); return; }
				const exact = owned && owned.manifest.owner.workspace === workspace ? owned : undefined;
				if (exact && exact.manifest.recovery !== "settled") {
					ctx.ui.notify("Retained Fusion ownership has an unsettled request. Reconcile or explicitly resolve it first.", "error");
					return;
				}
				if (exact) {
					try {
						// Retain on release failure: the claimed coordinator stays with
						// the process so a later cleanup retries without leaking the
						// gate or losing the ownership claim.
						workspaceLease = workspaceLease ?? await (await registry()).claim(exact.manifest, exact.token);
						await workspaceLease.release();
						workspaceLease = undefined;
					} catch (error) { ctx.ui.notify(`Cannot clean Fusion: ${String(error)}`, "error"); return; }
				}
			}
			disposeExecutor();
			controller.clear();
			syncFusionTools();
			state.supervisorUsage = createEmptyUsage();
			state.executorUsage = createEmptyUsage();
			state.executorTranscript = [];
			state.scoutMs = 0;
			state.scoutUsage = createEmptyUsage();
			// Cleanup ends the task: its scout-only budget (a run record never
			// materialized) must not leak into the next task's gates, and its
			// wait observation is disposed with it (R3).
			state.sessionBudget = undefined;
			clearRunWait();
			disarmBudgetTimer();
			updateWidget(ctx);
			ctx.ui.notify(
				"Fusion executor context and completed run data cleared. No temporary files were created.",
				"info",
			);
		},
	});

	pi.on("input", async (event, ctx) => {
		if (event.source !== "interactive" || event.text.trim().startsWith("/")) {
			return { action: "continue" };
		}
		// Typed while the agent is working on a run (Fusion mode or /fusion):
		// an amendment to that run, never a new task.
		if (event.streamingBehavior && state.runActive && state.phase !== "complete" && state.phase !== "failed") {
			if (event.images && event.images.length > 0) {
				ctx.ui.notify("Fusion runs are text-only; image attachments are not supported.", "warning");
				return { action: "handled" };
			}
			controller.amend(event.text);
			let saved = true;
			if (state.activeRun) {
				state.activeRun.originalTask = state.originalTask;
				try { await persistRunCritical(); } catch { saved = false; }
			}
			ctx.ui.notify(saved ? "Added to the current Fusion run." : "Added to the current Fusion run, but saving it failed: it will not survive a restart.", saved ? "info" : "warning");
			return { action: "transform", text: buildAmendmentMessage(event.text) };
		}
		if (!state.modeEnabled) {
			return { action: "continue" };
		}
		if (changingMode) { ctx.ui.notify("Fusion mode change is in progress.", "error"); return { action: "handled" }; }
		if (resolvingRun || (await unresolvedRuns(ctx.cwd)).length > 0) {
			ctx.ui.notify("An interrupted Fusion run requires recovery. Use /fusion-resume or /fusion-resolve.", "error");
			return { action: "handled" };
		}
		if (changingMode || resolvingRun) return { action: "handled" };
		if (controller.uncertain) {
			ctx.ui.notify("Fusion has an uncertain executor turn. Use /fusion-resume or inspect the interrupted run before continuing.", "error");
			return { action: "handled" };
		}
		if (event.images && event.images.length > 0) {
			ctx.ui.notify("Fusion mode is text-only; image attachments are not supported.", "warning");
			return { action: "handled" };
		}
		if (!state.executorModel) {
			ctx.ui.notify("Fusion mode has no executor configured; run /fusion-mode to reconfigure.", "warning");
			return { action: "continue" };
		}
		startRun(ctx, event.text);
		applySupervisorThinking(ctx, state.supervisorModel, state.supervisorThinking);
		return { action: "transform", text: buildSupervisorPrompt(event.text, executorLabel()) };
	});

	pi.on("agent_end", (event, ctx) => {
		if (!state.runActive) return;
		const supervisorTurnUsage = aggregateAssistantUsage(event.messages);
		state.supervisorUsage = addUsage(state.supervisorUsage, supervisorTurnUsage);
		// The supervisor's own turn is observable usage on Pi: it feeds the
		// run budget's supervisor role (with its provider, for ceilings).
		if (supervisorTurnUsage.totalTokens > 0 || supervisorTurnUsage.cost.total > 0) {
			recordBudgetTurn("supervisor", supervisorTurnUsage, state.supervisorModel?.provider, undefined);
		}
		// The supervisor's turn end is observed worker activity (R3): it keeps
		// the advisory stale flag honest between delegations.
		runWaitClock.markActivity({ observation: "implementing" });
		updateWidget(ctx);
	});

	// R3: the host fires these around every blocking user-facing extension
	// UI prompt (Pi SDK pin). While a run is active, a prompt is the run's
	// user-input wait: it pauses the active clock and is displayed with the
	// required action. The prompt's own outcome is not carried by the end
	// event, so the wait closes without a recorded outcome.
	pi.on("ui_prompt_start", (event, ctx) => {
		if (!state.runActive) return;
		const wait = piUiPromptWait(event.kind, event.title);
		runWaitClock.openWait({ id: `${event.kind}:${event.title ?? ""}`, kind: wait.kind, label: wait.label });
		updateWidget(ctx);
	});
	pi.on("ui_prompt_end", (event, ctx) => {
		if (!state.runActive) return;
		runWaitClock.closeWait({ id: `${event.kind}:${event.title ?? ""}` });
		runWaitClock.markActivity({ observation: "implementing" });
		updateWidget(ctx);
	});

	pi.on("agent_before_settle", (event) => {
		if (!state.runActive || state.delegating) return;
		let lastAssistantText = "";
		for (let i = event.context.llmMessages.length - 1; i >= 0; i--) {
			const message = event.context.llmMessages[i];
			if (message.role !== "assistant") continue;
			lastAssistantText = message.content
				.filter((part): part is TextContent => part.type === "text")
				.map((part) => part.text)
				.join("\n");
			break;
		}
		// The nudge lands as a trailing user message, so the runtime's post-commit
		// canContinue check passes whenever the context has any non-system message.
		const nudge = controller.continuation({
			lastAssistantText,
			outcome: event.outcome,
			canContinue:
				event.context.canContinue ||
				event.context.llmMessages.some((message) => message.role !== "system"),
		});
		if (!nudge) return;
		return {
			entries: [
				...event.entries,
				{
					type: "custom_message" as const,
					customType: "fusion-continue",
					content: nudge,
					display: true,
				},
			],
			continue: true,
		};
	});

	pi.on("agent_settled", (_event, ctx) => {
		if (!state.runActive) return;
		controller.settled(state.modeEnabled);
		updateWidget(ctx);
		if (state.activeRun?.metrics) {
			state.activeRun.metrics.finishedAt = new Date().toISOString();
			void persistRun();
		}
		// A settled run is not waiting on anything: its wait observation is
		// disposed with it (R3).
		if (!state.runActive || state.activeRun === undefined) { clearRunWait(); disarmBudgetTimer(); }
		syncFusionTools();
	});

	pi.on("session_start", async (_event, ctx) => {
		try {
			syncFusionTools();
		} catch {}
		// A previous process may have left a settled run owning this workspace:
		// adopt that claim so /fusion-clean can release it instead of leaving the
		// ownership record permanently stranded.
		try {
			if (!workspaceLease) {
				const owned = await (await registry()).inspect(await canonical(ctx.cwd));
				if (owned && owned.manifest.recovery === "settled" && owned.manifest.owner.harness === "pi" &&
					owned.manifest.owner.workspace === await canonical(ctx.cwd) && owned.manifest.owner.supervisorId === ctx.sessionManager.getSessionId()) {
					workspaceLease = await (await registry()).claim(owned.manifest, owned.token);
				}
			}
		} catch { /* Fail closed: an unreadable ownership record stays owned. */ }
		try {
			const runs = await unresolvedRuns(ctx.cwd);
			if (runs.length > 0) {
				ctx.ui.notify(
					"Interrupted Fusion run found. Use /fusion-resume or inspect it and use /fusion-resolve.",
					"warning",
				);
			}
		} catch { /* Interrupted discovery stays silent; the guards re-check later. */ }
	});

	pi.on("session_shutdown", async () => {
		controller.deactivate();
		state.modeEnabled = false;
		state.supervisorUsage = createEmptyUsage();
		state.executorUsage = createEmptyUsage();
		state.executorTranscript = [];
		state.scoutMs = 0;
		state.scoutUsage = createEmptyUsage();
		clearRunWait();
		disarmBudgetTimer();
		disposeExecutor();
		try { await runWrites; await loadDurablePromise?.then((loaded) => loaded?.dispose()); }
		finally { workspaceLease?.close(); workspaceLease = undefined; }
		try {
			syncFusionTools();
		} catch {}
	});

	try {
		syncFusionTools();
	} catch {}
}
