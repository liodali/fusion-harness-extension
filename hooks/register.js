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
// - The mod owns two small workspace files: the role models and efforts
//   (shared with the sidecar) and the mode switch. Changing either needs no
//   model turn.
// - While the mode is on it also turns the input box red by changing two
//   colors in the person's active custom theme file, which Claude Code
//   reloads live, and puts the file back afterwards. A mod cannot select a
//   custom theme itself, so built-in themes need one /theme pick first.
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

export const ROLES = ["supervisor", "executor", "scout"];
export const MODELS = ["haiku", "sonnet", "opus", "fable"];
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
/** What the plugin's agent files carry; a test keeps these in step. */
export const DEFAULT_MODELS = { supervisor: "session", executor: "sonnet", scout: "sonnet" };
export const DEFAULT_EFFORTS = { supervisor: "low", executor: "xhigh" };

/** "session" (the supervisor's default) leaves it on the /model selection;
 * the scout can instead follow the executor (its default) or the supervisor. */
/** What the Models menu offers: haiku stays accepted by /fusion-config but is
 * not a choice worth a button. */
const menuModelsFor = (role) => modelsFor(role).filter((model) => model !== "haiku");
const modelsFor = (role) => (role === "supervisor" ? [...MODELS, "session"] : role === "scout" ? [...MODELS, "executor", "supervisor"] : MODELS);

export function parseRoleConfig(value) {
	const config = { models: {}, efforts: {} };
	for (const role of ROLES) {
		if (modelsFor(role).includes(value?.[role])) config.models[role] = value[role];
		if (EFFORTS.includes(value?.effort?.[role])) config.efforts[role] = value.effort[role];
	}
	return config;
}

/** The choice for a role, falling back to the shipped default. */
export function roleChoice(config, role) {
	const stored = config.models[role];
	if (role === "scout" && (!stored || stored === "executor" || stored === "supervisor")) {
		const followed = roleChoice(config, stored === "supervisor" ? "supervisor" : "executor");
		return { model: followed.model, effort: config.efforts.scout, follows: stored === "supervisor" ? "supervisor" : "executor" };
	}
	return { model: stored || DEFAULT_MODELS[role], effort: config.efforts[role] || DEFAULT_EFFORTS[role] };
}

/** A tier name for a full model id ("claude-opus-5-5" → "opus"). */
export function tierOf(modelId) {
	return MODELS.find((tier) => String(modelId || "").toLowerCase().includes(tier));
}

/** `/fusion-config [supervisor|executor|scout] [model] [effort]`, or `default`
 * to clear the role; no role means the executor. Undefined for anything else. */
export function parseConfigArgs(args) {
	const words = String(args || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
	const role = ROLES.includes(words[0]) ? words.shift() : "executor";
	if (words.length === 1 && words[0] === "default") return { role, reset: true };
	const choice = { role };
	for (const word of words) {
		if (!choice.model && modelsFor(role).includes(word)) choice.model = word;
		else if (!choice.effort && EFFORTS.includes(word)) choice.effort = word;
		else return undefined;
	}
	return choice.model || choice.effort ? choice : undefined;
}

const describeRole = (config, role) => {
	const { model, effort, follows } = roleChoice(config, role);
	if (follows && !config.models.scout) return "= exec";
	if (follows === "supervisor") return "= sup";
	if (model === "session") return "session model";
	return effort && model !== "haiku" ? `${model}/${effort}` : model;
};

export function roleLine(config) {
	return `sup ${describeRole(config, "supervisor")} · exec ${describeRole(config, "executor")} · scout ${describeRole(config, "scout")}`;
}

// ----- The red input box. -----

const RED_BORDER = { promptBorder: "#ff4d4f", promptBorderShimmer: "#ff8a8c" };
const BUILTIN_THEMES = ["dark", "light", "dark-daltonized", "light-daltonized", "dark-ansi", "light-ansi"];

/** The theme with only the input box's lines changed. */
export function redTheme(source) {
	return { ...source, overrides: { ...(source?.overrides ?? {}), ...RED_BORDER } };
}

/** The painted file with the person's colors back: the original text, or, if
 * the file was edited meanwhile, that edit with only the two colors undone. */
export function unpaintedTheme(current, painted) {
	if (current === painted.written) return painted.original;
	const theme = JSON.parse(current);
	const before = JSON.parse(painted.original).overrides ?? {};
	const overrides = { ...(theme.overrides ?? {}) };
	for (const key of Object.keys(RED_BORDER)) {
		if (before[key] === undefined) delete overrides[key];
		else overrides[key] = before[key];
	}
	return `${JSON.stringify({ ...theme, overrides }, null, 2)}\n`;
}

export const MODE_CONTEXT = "Fusion mode is ON in this workspace. For any request that changes files here, you are the Fusion supervisor, not the implementer: call fusion_start with the request (unless a run is already active), follow the protocol it returns, delegate the implementation with fusion_delegate, settle it with fusion_reconcile, and call fusion_reset when the work is done. Your own Edit and Write calls in this workspace are refused. Questions and read-only requests need no run: just answer them.";

/** Added to a message the operator sends while a run is in progress, so the
 * supervisor records it on the run instead of treating it as a new task. */
export const AMENDMENT_CONTEXT = "A Fusion run is in progress in this workspace. Unless this message is only a question or a stop request, it amends the current run, not a new task: call fusion_amend with the user's words verbatim and follow what it returns. Do not call fusion_start for it.";

/** True for a snapshot whose run can still take an amendment. */
export function runInProgress(status) {
	return !!status && status.phase !== "complete" && status.phase !== "failed";
}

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
const PAINTED_KEY = "paintedTheme";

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
/** The band starts folded to one "Fusion on/off" button in the desktop app. */
let bandOpen = false;
let menuRole = "executor";
/** Set only by the operator's /fusion takeover; a reload drops it, which is
 * the safe direction. */
let takeover = false;
let taskInputOpen = false;
/** False under `claude -p` and the SDK, which have no input box to color. */
let interactive = true;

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

const readConfig = async ($) => parseRoleConfig(await readJson($, CONFIG_PATH));
const isModeOn = async ($) => (await readJson($, MODE_PATH))?.on === true;

async function saveChoice($, { role, model, effort, reset }) {
	const config = await readConfig($);
	if (reset) { delete config.models[role]; delete config.efforts[role]; }
	if (model) config.models[role] = model;
	if (effort) config.efforts[role] = effort;
	await writeJson($, CONFIG_PATH, { ...config.models, ...(Object.keys(config.efforts).length ? { effort: config.efforts } : {}) });
}

async function unpaint($, painted) {
	await $.fs.write(painted.path, unpaintedTheme(await $.fs.read(painted.path), painted));
	await $.store.set(PAINTED_KEY, null);
}

/** Turns the input box red while the mode is on. The theme file is user-wide,
 * so what it held is remembered in the store, across sessions. A failure
 * costs the color only, never the mode. */
async function paintInput($, red) {
	try {
		if (!interactive) return;
		const painted = await $.store.get(PAINTED_KEY);
		if (!red) { if (painted) await unpaint($, painted); return; }
		const current = String((await $.config.list()).find((row) => row.key === "theme")?.value);
		const slug = /^custom:([\w-]+)$/.exec(current)?.[1];
		if (painted) {
			if (painted.slug === slug) return;
			await unpaint($, painted);
		}
		const themes = `${(await $.env.get("CLAUDE_CONFIG_DIR")) || `${await $.env.get("HOME")}/.claude`}/themes`;
		if (!slug) {
			const starter = `${themes}/fusion.json`;
			if (!(await $.fs.exists(starter))) await $.fs.write(starter, `${JSON.stringify({ name: "Fusion", base: BUILTIN_THEMES.includes(current) ? current : "dark", overrides: {} }, null, 2)}\n`);
			$.ui.toast("Fusion: for a red input box, pick the Fusion theme once in /theme, then run /fusion on");
			return;
		}
		const path = `${themes}/${slug}.json`;
		const original = await $.fs.read(path);
		const written = `${JSON.stringify(redTheme(JSON.parse(original)), null, 2)}\n`;
		await $.store.set(PAINTED_KEY, { slug, path, original, written });
		await $.fs.write(path, written);
	} catch (error) {
		$.ui.toast(`Fusion: the input color was not changed (${String(error)})`);
	}
}

async function setMode($, enabled) {
	takeover = false;
	await writeJson($, MODE_PATH, { on: enabled });
	await paintInput($, enabled);
}

async function fusionScreen($) {
	const config = await readConfig($);
	const enabled = await isModeOn($);
	const row = (role) => {
		const isDefault = !config.models[role] && !config.efforts[role];
		return `  ${role.padEnd(11)} ${describeRole(config, role)}${isDefault ? " (default)" : ""}`;
	};
	return [
		`Fusion mode: ${enabled ? "ON" : "OFF"}${enabled && takeover ? " (takeover: direct edits allowed)" : ""}`,
		row("supervisor"),
		row("executor"),
		row("scout"),
		"",
		"/fusion on | off | takeover",
		`/fusion-config supervisor|executor|scout [${MODELS.join("|")}] [${EFFORTS.join("|")}] | default`,
		"The scout also takes executor (its default) or supervisor, to follow that role's model.",
		`The supervisor follows your /model selection by default (now ${await $.session.model()}); pick a tier to run it on another model while the mode is on.`,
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
	bandOpen = false;
	takeover = false;
	interactive = true;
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
		try { await $.command.register({ name: "fusion-config", description: "Choose a Fusion role's model and effort", argumentHint: "[supervisor|executor|scout] [model] [effort]", immediate: true }); } catch {}
		try { await $.command.register({ name: "fusion-doctor", description: "Diagnose the Fusion sidecar (read-only)" }); } catch {}
		try { await $.command.register({ name: "fusion-resume", description: "Report the retained run and reissue an outstanding delegation" }); } catch {}
		try { await $.command.register({ name: "fusion-stop", description: "Stop the outstanding Fusion delegation or scout", argumentHint: "[reason]", immediate: true }); } catch {}
		try { await $.command.register({ name: "fusion-clean", description: "Finish the run and release workspace ownership" }); } catch {}
		interactive = e.isInteractive !== false;
		try { if (await isModeOn($)) await paintInput($, true); } catch {}
		return next(e);
	});

	// The red color is user-wide; it does not outlive a Fusion mode session.
	on("session.end", async ($, e, next) => {
		try { if (await isModeOn($)) await paintInput($, false); } catch {}
		return next(e);
	});

	// While the mode is on, the main loop's requests run the supervisor's
	// model and effort. Subagents carry an agentId and are left alone.
	on("turn.step", async function* ($, e, next) {
		let request = e;
		try {
			if (!e.agentId && (await isModeOn($))) {
				const { model, effort } = roleChoice(await readConfig($), "supervisor");
				if (model !== "session") request = { ...e, model, ...(model === "haiku" ? {} : { effort }) };
			}
		} catch {}
		return yield* next(request);
	});

	// "fusion on" beside the permission mode: the hint line in the terminal,
	// the footer's mode labels where there is no such line.
	on("ui.render", { component: "PromptHint" }, async ($, e, next) => {
		if (e.surface !== "terminal" || !(await isModeOn($))) return next(e);
		return next({ ...e, props: { ...e.props, tail: takeover ? "fusion takeover" : "fusion on" } });
	});
	on("ui.render", { component: "SessionMode" }, async ($, e, next) => {
		if (e.surface === "terminal" || !(await isModeOn($))) return next(e);
		return next({ ...e, props: { ...e.props, modes: [...e.props.modes, takeover ? "fusion takeover" : "fusion on"] } });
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
				if (!choice) return shown(`Use /fusion-config [supervisor|executor|scout] [${MODELS.join("|")}] [${EFFORTS.join("|")}], or a role then default.`);
				await saveChoice($, choice);
				$.ui.invalidate("ui.render");
			}
			return shown(await fusionScreen($));
		} catch (error) { return shown(String(error)); }
	});
	on("command.run", { command: "fusion-status" }, async ($) => {
		try { return shown(`${bandSummary(await readStatus($))} · ${roleLine(await readConfig($))}`); } catch (error) { return shown(String(error)); }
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
		const context = [];
		try {
			if (!e.command && !takeover && await isModeOn($)) context.push(MODE_CONTEXT);
			// The band's own buttons submit "Use the fusion_… tool" prompts.
			if (!e.command && !/^Use the fusion_\w+ tool/.test(String(e.text ?? ""))) { invalidateStatus(); if (runInProgress(await readStatus($))) context.push(AMENDMENT_CONTEXT); }
		} catch {}
		return next(context.length ? { ...e, context: [...(e.context ?? []), ...context] } : e);
	});

	on("tool.call", { tool: "Edit" }, gateEdit);
	on("tool.call", { tool: "Write" }, gateEdit);
	on("tool.call", { tool: "NotebookEdit" }, gateEdit);

	// The role's model and effort are applied to the launch itself, so they
	// hold whatever the supervisor passed.
	on("tool.call", { tool: "Agent" }, async ($, e, next) => {
		let launch = e;
		try {
			const role = /^(?:fusion-claudecode:)?fusion-(executor|scout)$/.exec(e.subagent_type || "")?.[1];
			if (role) {
				const config = await readConfig($);
				let { model, effort, follows } = roleChoice(config, role);
				// An unpinned scout keeps a model the supervisor passed: that is the
				// one-per-run escalation to the supervisor's model.
				if (follows === "executor" && tierOf(e.model)) model = tierOf(e.model);
				if (model === "session") model = tierOf(await $.session.model()) || "sonnet";
				launch = { ...e, model, ...(effort && model !== "haiku" ? { effort } : {}) };
			}
		} catch {}
		return next(launch);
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

		const config = await readConfig($);
		if (configMenuOpen) {
			const current = roleChoice(config, menuRole);
			const pick = async (model) => { configMenuOpen = false; await saveChoice($, { role: menuRole, model }); redraw(); };
			const nextRole = () => ROLES[(ROLES.indexOf(menuRole) + 1) % ROLES.length];
			const nextEffort = () => EFFORTS[(EFFORTS.indexOf(current.effort) + 1) % EFFORTS.length];
			return Box({
				flexDirection: "column",
				children: [
					Box({ flexDirection: "row", columnGap: 2, children: [
					Button({ key: "fusion-role", label: `${menuRole} ⇄`, hotkey: "r", plain: true, onPress: () => { menuRole = nextRole(); redraw(); } }),
					...menuModelsFor(menuRole).map((model, index) => Button({ key: `fusion-${model}`, label: model, hotkey: String(index + 1), plain: true, dimColor: model !== (config.models[menuRole] || (menuRole === "scout" ? "executor" : DEFAULT_MODELS[menuRole])), onPress: () => pick(model) })),
					] }),
					Box({ flexDirection: "row", columnGap: 2, children: [
					Button({ key: "fusion-effort", label: `effort ${current.effort || "default"} ⇄`, hotkey: "e", plain: true, onPress: async () => { await saveChoice($, { role: menuRole, effort: nextEffort() }); redraw(); } }),
					Button({ key: "fusion-config-cancel", label: "cancel", hotkey: "c", plain: true, onPress: () => { configMenuOpen = false; redraw(); } }),
					Text({ dimColor: true, children: [roleLine(config)] }),
					] }),
				],
			});
		}

		const modeOn = await isModeOn($);
		const modeLabel = modeOn ? (takeover ? "Fusion takeover" : "Fusion on") : "Fusion off";
		const foldable = e.surface !== undefined && e.surface !== "terminal";
		if (foldable && !bandOpen) {
			return Box({
				flexDirection: "row",
				children: [Button({ key: "fusion-expand", label: `${modeLabel} ▸`, hotkey: "f", plain: true, dimColor: !modeOn, onPress: () => { bandOpen = true; redraw(); } })],
			});
		}
		return Box({
			flexDirection: "column",
			children: [
				Box({ flexDirection: "row", columnGap: 2, children: [
				...(foldable ? [Button({ key: "fusion-collapse", label: "▾", hotkey: "f", plain: true, onPress: () => { bandOpen = false; configMenuOpen = false; taskInputOpen = false; redraw(); } })] : []),
				Text({ children: [`${modeOn ? (takeover ? "[takeover] " : "[ON] ") : "[off] "}${bandSummary(status)}`] }),
				Button({ key: "fusion-mode", label: modeOn ? "Mode off" : "Mode on", hotkey: "m", plain: true, onPress: async () => { await setMode($, !modeOn); redraw(); } }),
				Button({ key: "fusion-start", label: "Start", hotkey: "s", plain: true, onPress: () => { taskInputOpen = true; configMenuOpen = false; redraw(); } }),
				Button({ key: "fusion-status", label: "Status", hotkey: "t", plain: true, onPress: async () => { $.ui.toast(bandSummary(await readStatus($))); } }),
				Button({ key: "fusion-config", label: "Models", hotkey: "c", plain: true, onPress: () => { configMenuOpen = true; taskInputOpen = false; redraw(); } }),
				Button({ key: "fusion-clean", label: "Reset", hotkey: "x", plain: true, onPress: () => { takeover = false; submit(INSTRUCTIONS.clean); } }),
				] }),
				Text({ dimColor: true, children: [roleLine(config)] }),
			],
		});
	});
}
