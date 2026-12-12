// The Fusion mod: a live band above the prompt plus the fusion commands.
//
// What this file does, and what it deliberately does not do:
// - The band READS `.claude/fusion-status.json`, the snapshot the Fusion
//   sidecar writes on every persisted state change. The snapshot is a cache;
//   the ownership registry remains the authority, and a missing file reads
//   as "no run" — never a guess.
// - Buttons and commands never bypass the protocol: anything that touches a
//   run submits a prompt, so the supervisor (this session) stays the one
//   calling the fusion tools and following the guided recovery.
// - The mod owns two small workspace files: the role models (shared with the
//   sidecar) and the mode switch. Changing either needs no model turn.
// - Every host is respected: where nothing draws (claude -p, the SDK),
//   the commands still answer with text.

// ----- Pure helpers, exported for the unit tests. -----

export function parseStatusSnapshot(value) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
	const snapshot = value;
	if (typeof snapshot.runId !== "string" || !snapshot.runId) return undefined;
	return snapshot;
}

export function bandSummary(status) {
	if (!status) return "Fusion: no run in this workspace";
	const phase = typeof status.phase === "string" ? status.phase : "unknown";
	const pending = status.pending ? ` · pending ${status.pending.action}` : status.awaiting ? ` · ${status.awaiting.kind} outstanding` : "";
	const runId = String(status.runId).slice(0, 8);
	return `Fusion: ${phase} · run ${runId}${pending}`;
}

export const INSTRUCTIONS = {
	run: (task) => `Use the fusion_start tool with this task, then follow the supervisor protocol it returns for the rest of the run: ${task}`,
	status: `Use the fusion_status tool and relay its output verbatim.`,
	doctor: `Use the fusion_doctor tool and relay its full output verbatim.`,
	resume: `Use the fusion_resume tool and follow what it returns exactly.`,
	stop: (reason) => `Use the fusion_stop tool with this reason: ${reason || "operator stop"}`,
	clean: `Use the fusion_reset tool and relay its output verbatim; if it refuses, follow the guided recovery in its refusal exactly.`,
};

export const MODELS = ["haiku", "sonnet", "opus", "fable"];
/** What the plugin's agent files carry; a test keeps these in step. */
export const DEFAULT_MODELS = { executor: "sonnet", scout: "haiku" };

export function parseRoleModels(value) {
	const models = {};
	for (const role of ["executor", "scout"]) if (MODELS.includes(value?.[role])) models[role] = value[role];
	return models;
}

/** `/fusion-config [executor|scout] <model|default>`; a bare model means the
 * executor. Undefined for anything else. */
export function parseConfigArgs(args) {
	const words = String(args || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
	const role = words[0] === "executor" || words[0] === "scout" ? words.shift() : "executor";
	const [model] = words;
	if (words.length !== 1 || (model !== "default" && !MODELS.includes(model))) return undefined;
	return { role, model };
}

export function roleLine(models) {
	return `exec ${models.executor || DEFAULT_MODELS.executor} · scout ${models.scout || DEFAULT_MODELS.scout}`;
}

export const MODE_CONTEXT = "Fusion mode is ON in this workspace. For any request that changes files here, you are the Fusion supervisor, not the implementer: call fusion_start with the request (unless a run is already active), follow the protocol it returns, delegate the implementation with fusion_delegate, settle it with fusion_reconcile, and call fusion_reset when the work is done. Your own Edit and Write calls in this workspace are refused. Questions and read-only requests need no run: just answer them.";

/** True when `path` is inside `root`, with `.` and `..` resolved as text. */
export function isInside(root, path) {
	const resolve = (value) => {
		const parts = [];
		for (const part of value.split(/[\\/]+/)) {
			if (part === "..") parts.pop();
			else if (part && part !== ".") parts.push(part);
		}
		return parts.join("/");
	};
	const absolute = /^([\\/]|[A-Za-z]:)/.test(path) ? path : `${root}/${path}`;
	return `${resolve(absolute)}/`.startsWith(`${resolve(root)}/`);
}

// ----- The mod. -----

const STATUS_PATH = ".claude/fusion-status.json";
const CONFIG_PATH = ".claude/fusion-config.json";
const MODE_PATH = ".claude/fusion-mode.json";
const STATUS_TTL_MS = 750;

/** The manual-approve surface: commands that destroy state while a Fusion
 * run owns the workspace. Outside an active run, Claude Code's own
 * permission flow stays in charge — the guard is the run's approve gate,
 * not a second global gate. */
const RISKY_COMMAND = /\brm\s+-rf?\b|\bgit\s+reset\s+--hard\b|\bgit\s+push\b[^|]*--force\b|\bgit\s+clean\b[^|]*-[fxd]|\bchmod\s+-R\b|\bsudo\b/;

export function isRiskyCommand(command) {
	return typeof command === "string" && RISKY_COMMAND.test(command);
}

let statusCache = { at: 0, value: undefined, text: undefined };
let configMenuOpen = false;
let menuRole = "executor";
/** Set only by the operator's /fusion takeover; a reload drops it, which is
 * the safe direction. */
let takeover = false;
let taskInputOpen = false;

/** The sidecar's workspace is the git top level, so look upward for it. */
async function workspaceRoot($) {
	const start = await $.session.root();
	let current = start;
	while (current) {
		try { if (await $.fs.exists(`${current}/.git`)) return current; } catch { break; }
		current = current.slice(0, current.lastIndexOf("/"));
	}
	return start;
}

async function readJson($, path) {
	try { return JSON.parse(await $.fs.read(`${await workspaceRoot($)}/${path}`)); } catch { return undefined; }
}

async function writeJson($, path, value) {
	await $.fs.write(`${await workspaceRoot($)}/${path}`, `${JSON.stringify(value)}\n`);
}

const readModels = async ($) => parseRoleModels(await readJson($, CONFIG_PATH));
const isModeOn = async ($) => (await readJson($, MODE_PATH))?.on === true;

async function setModel($, role, model) {
	const models = await readModels($);
	if (model === "default") delete models[role];
	else models[role] = model;
	await writeJson($, CONFIG_PATH, models);
	return models;
}

async function setMode($, enabled) {
	takeover = false;
	await writeJson($, MODE_PATH, { on: enabled });
}

async function fusionScreen($) {
	const models = await readModels($);
	const enabled = await isModeOn($);
	const row = (role) => `  ${role.padEnd(11)} ${models[role] || `${DEFAULT_MODELS[role]} (default)`}`;
	return [
		`Fusion mode: ${enabled ? "ON" : "OFF"}${enabled && takeover ? " (takeover: direct edits allowed)" : ""}`,
		`  supervisor  ${await $.session.model()} (change with /model)`,
		row("executor"),
		row("scout"),
		"",
		"/fusion on | off | takeover",
		`/fusion-config executor|scout ${MODELS.join("|")}|default`,
	].join("\n");
}

async function readStatus($) {
	const now = Date.now();
	if (now - statusCache.at < STATUS_TTL_MS) return statusCache.value;
	try {
		const text = await $.fs.read(`${await workspaceRoot($)}/${STATUS_PATH}`);
		statusCache = { at: now, value: parseStatusSnapshot(JSON.parse(text)), text };
	} catch {
		statusCache = { at: now, value: undefined, text: undefined };
	}
	return statusCache.value;
}

function invalidateStatus() {
	statusCache = { at: 0, value: undefined, text: undefined };
}

/** Test seam: the snapshot cache is module state; tests (and any future
 * refresh trigger) reset it through this instead of waiting out the TTL. */
export function resetStatusCache() {
	invalidateStatus();
	configMenuOpen = false;
	taskInputOpen = false;
	menuRole = "executor";
	takeover = false;
}

const argsOf = (e) => (e.args || "").trim();
const shown = (text) => ({ text, isTextDisplayOnly: true });

/** The mode's gate: the supervisor's own file edits are refused. Subagents
 * (the executor) carry an agentId and pass. This is a guardrail, not a
 * sandbox: Bash can still write files. */
async function gateEdit($, e, next) {
	try {
		if (e.agentId || takeover || !(await isModeOn($))) return next(e);
		if (!isInside(await workspaceRoot($), String(e.file_path ?? e.notebook_path ?? ""))) return next(e);
	} catch (error) {
		return { deny: `The Fusion mode gate failed and refused the edit: ${String(error)}` };
	}
	return { deny: "Fusion mode is on: the supervisor does not edit the workspace. Delegate with fusion_delegate (fusion_start first if no run is active). If the executor is stuck, ask the operator to run /fusion takeover." };
}

export function register(on) {
	// The commands are registered with literal names, so the pre-install
	// review (`claude plugin validate`) spells out exactly what this mod
	// adds; each registration catches on its own, because a name another
	// source already owns (a project .claude/commands file) must not skip
	// the rest of the hook.
	on("session.start", async ($, e, next) => {
		try { await $.command.register({ name: "fusion", description: "Turn Fusion mode on or off and show the roles", argumentHint: "[on|off|takeover]", immediate: true }); } catch {}
		try { await $.command.register({ name: "fusion-run", description: "Start a Fusion run with the given task", argumentHint: "<task>" }); } catch {}
		try { await $.command.register({ name: "fusion-status", description: "Show the Fusion run status (read from the sidecar's snapshot)", immediate: true }); } catch {}
		try { await $.command.register({ name: "fusion-config", description: "Choose the executor or scout model", argumentHint: "[executor|scout] [model|default]", immediate: true }); } catch {}
		try { await $.command.register({ name: "fusion-doctor", description: "Diagnose the Fusion sidecar (read-only)" }); } catch {}
		try { await $.command.register({ name: "fusion-resume", description: "Report the retained run and reissue an outstanding delegation" }); } catch {}
		try { await $.command.register({ name: "fusion-stop", description: "Stop the outstanding Fusion delegation or scout", argumentHint: "[reason]", immediate: true }); } catch {}
		try { await $.command.register({ name: "fusion-clean", description: "Finish the run and release workspace ownership" }); } catch {}
		return next(e);
	});

	// A command's `text` is only printed. Work for the model is submitted as a
	// prompt, without awaiting it: the turn starts after the command returns.
	on("command.run", { command: "fusion" }, async ($, e) => {
		try {
			const action = argsOf(e).toLowerCase();
			if (action === "on" || action === "off") await setMode($, action === "on");
			else if (action === "takeover") takeover = true;
			else if (action) return shown("Use /fusion, /fusion on, /fusion off or /fusion takeover.");
			$.ui.invalidate("ui.render");
			return shown(await fusionScreen($));
		} catch (error) { return shown(String(error)); }
	});
	on("command.run", { command: "fusion-config" }, async ($, e) => {
		try {
			if (argsOf(e)) {
				const choice = parseConfigArgs(argsOf(e));
				if (!choice) return shown(`Use /fusion-config [executor|scout] <${MODELS.join("|")}|default>.`);
				await setModel($, choice.role, choice.model);
				$.ui.invalidate("ui.render");
			}
			return shown(await fusionScreen($));
		} catch (error) { return shown(String(error)); }
	});
	on("command.run", { command: "fusion-status" }, async ($) => {
		try { return shown(`${bandSummary(await readStatus($))} · ${roleLine(await readModels($))}`); } catch (error) { return shown(String(error)); }
	});
	on("command.run", { command: "fusion-run" }, async ($, e) => {
		if (!argsOf(e)) return shown("Type the task after the command, as in /fusion-run <what to do>, or press s in the Fusion band.");
		void $.prompt.submit({ text: INSTRUCTIONS.run(argsOf(e)), asUser: true }).then(invalidateStatus);
		return {};
	});
	on("command.run", { command: "fusion-doctor" }, async ($) => { void $.prompt.submit({ text: INSTRUCTIONS.doctor, asUser: true }).then(invalidateStatus); return {}; });
	on("command.run", { command: "fusion-resume" }, async ($) => { void $.prompt.submit({ text: INSTRUCTIONS.resume, asUser: true }).then(invalidateStatus); return {}; });
	on("command.run", { command: "fusion-stop" }, async ($, e) => { void $.prompt.submit({ text: INSTRUCTIONS.stop(argsOf(e)), asUser: true }).then(invalidateStatus); return {}; });
	on("command.run", { command: "fusion-clean" }, async ($) => { takeover = false; void $.prompt.submit({ text: INSTRUCTIONS.clean, asUser: true }).then(invalidateStatus); return {}; });

	on("prompt.submit", async ($, e, next) => {
		let armed = false;
		try { armed = !e.command && !takeover && await isModeOn($); } catch {}
		return next(armed ? { ...e, context: [...(e.context ?? []), MODE_CONTEXT] } : e);
	});

	on("tool.call", { tool: "Edit" }, gateEdit);
	on("tool.call", { tool: "Write" }, gateEdit);
	on("tool.call", { tool: "NotebookEdit" }, gateEdit);

	// The chosen role model is applied to the launch itself, so it holds
	// whatever the supervisor passed.
	on("tool.call", { tool: "Agent" }, async ($, e, next) => {
		let model;
		try {
			const role = /^(?:fusion-claudecode:)?fusion-(executor|scout)$/.exec(e.subagent_type || "")?.[1];
			if (role) model = (await readModels($))[role];
		} catch {}
		return next(model ? { ...e, model } : e);
	});

	// The manual-approve guard: while a Fusion run is active, a risky Bash
	// command waits for the operator's answer; the safe default is Refuse, so
	// a dismissed question, an unanswered one, or a headless `claude -p` run
	// refuses the command. Outside an active run the guard stays out of the
	// way and Claude Code's own permission flow decides.
	on("tool.call", { tool: "Bash" }, async ($, e, next) => {
		try {
			if (!isRiskyCommand(e.command)) return next(e);
			const status = await readStatus($);
			if (!status) return next(e);
			let answer = "Refuse";
			try {
				answer = await $.ui.ask(`Fusion manual approve — run this command? ${e.command}`, ["Run it", "Refuse"]);
			} catch { /* dismissed, unanswered, or headless: the safe default stands. */ }
			if (answer !== "Run it") return { deny: "The operator declined this command in the Fusion manual-approve guard. Ask before trying a different approach." };
			return next(e);
		} catch (error) {
			return { deny: `The Fusion manual-approve guard failed and refused the command: ${String(error)}` };
		}
	});

	// The band above the prompt.
	on("ui.render", { component: "AbovePrompt" }, async ($, e, next) => {
		const { Box, Text, Button, Input } = $.ui.resolve(e);
		const status = await readStatus($);
		const redraw = () => $.ui.invalidate("ui.render");
		const submit = (text) => { void $.prompt.submit({ text, asUser: true }).then(() => { invalidateStatus(); redraw(); }); };

		if (taskInputOpen) {
			return Box({
				flexDirection: "row",
				columnGap: 1,
				children: [
					Text({ children: ["Fusion task: "] }),
					Input({
						key: "fusion-task",
						label: "Fusion task",
						placeholder: "Describe the task and press Enter",
						value: "",
						submitLabel: "run",
						onSubmit: (task) => {
							taskInputOpen = false;
							if (task && task.trim()) submit(INSTRUCTIONS.run(task.trim()));
							else redraw();
						},
					}),
					Button({ key: "fusion-cancel", label: "cancel", hotkey: "esc", plain: true, onPress: () => { taskInputOpen = false; redraw(); } }),
				],
			});
		}

		const models = await readModels($);
		if (configMenuOpen) {
			const current = models[menuRole] || DEFAULT_MODELS[menuRole];
			const pick = async (model) => { configMenuOpen = false; await setModel($, menuRole, model); redraw(); };
			return Box({
				flexDirection: "row",
				columnGap: 2,
				children: [
					Button({ key: "fusion-role", label: `${menuRole} ⇄`, hotkey: "r", plain: true, onPress: () => { menuRole = menuRole === "executor" ? "scout" : "executor"; redraw(); } }),
					...MODELS.map((model, index) => Button({ key: `fusion-${model}`, label: model, hotkey: String(index + 1), plain: true, dimColor: model !== current, onPress: () => pick(model) })),
					Button({ key: "fusion-config-cancel", label: "cancel", hotkey: "c", plain: true, onPress: () => { configMenuOpen = false; redraw(); } }),
				],
			});
		}

		const modeOn = await isModeOn($);
		return Box({
			flexDirection: "row",
			columnGap: 2,
			children: [
				Text({ children: [`${modeOn ? (takeover ? "[takeover] " : "[ON] ") : "[off] "}${bandSummary(status)} · ${roleLine(models)}`] }),
				Button({ key: "fusion-mode", label: modeOn ? "Mode off" : "Mode on", hotkey: "m", plain: true, onPress: async () => { await setMode($, !modeOn); redraw(); } }),
				Button({ key: "fusion-start", label: "Start", hotkey: "s", plain: true, onPress: () => { taskInputOpen = true; configMenuOpen = false; redraw(); } }),
				Button({ key: "fusion-status", label: "Status", hotkey: "t", plain: true, onPress: async () => { $.ui.toast(bandSummary(await readStatus($))); } }),
				Button({ key: "fusion-config", label: "Models", hotkey: "c", plain: true, onPress: () => { configMenuOpen = true; taskInputOpen = false; redraw(); } }),
				Button({ key: "fusion-clean", label: "Reset", hotkey: "x", plain: true, onPress: () => { takeover = false; submit(INSTRUCTIONS.clean); } }),
			],
		});
	});
}
