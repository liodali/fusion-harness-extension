// The Fusion mod: a live band above the prompt plus the fusion commands.
//
// What this file does, and what it deliberately does not do:
// - The band READS `.claude/fusion-status.json`, the snapshot the Fusion
//   sidecar writes on every persisted state change. The snapshot is a cache;
//   the ownership registry remains the authority, and a missing file reads
//   as "no run" — never a guess.
// - Buttons and commands never bypass the protocol: they submit the same
//   instructions a typed command would, so the supervisor (this session)
//   stays the one calling the fusion tools and following the guided
//   recovery. The mod is a view and a launcher, not a second controller.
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
	const model = status.model && status.model.modelId ? ` · exec ${status.model.modelId}` : "";
	const pending = status.pending ? ` · pending ${status.pending.action}` : status.awaiting ? ` · ${status.awaiting.kind} outstanding` : "";
	const runId = String(status.runId).slice(0, 8);
	return `Fusion: ${phase} · run ${runId}${model}${pending}`;
}

export const INSTRUCTIONS = {
	run: (task) => `Use the fusion_start tool with this task, then follow the supervisor protocol it returns for the rest of the run: ${task}`,
	status: `Use the fusion_status tool and relay its output verbatim.`,
	config: (model) => `Use the fusion_configure tool with model ${model}, then confirm what it wrote.`,
	doctor: `Use the fusion_doctor tool and relay its full output verbatim.`,
	resume: `Use the fusion_resume tool and follow what it returns exactly.`,
	stop: (reason) => `Use the fusion_stop tool with this reason: ${reason || "operator stop"}`,
	clean: `Use the fusion_reset tool and relay its output verbatim; if it refuses, follow the guided recovery in its refusal exactly.`,
};

// ----- The mod. -----

const STATUS_PATH = ".claude/fusion-status.json";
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
let taskInputOpen = false;

async function readStatus($) {
	const now = Date.now();
	if (now - statusCache.at < STATUS_TTL_MS) return statusCache.value;
	try {
		const text = await $.fs.read(STATUS_PATH);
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
}

export function register(on) {
	// The commands are registered with literal names, so the pre-install
	// review (`claude plugin validate`) spells out exactly what this mod
	// adds; each registration catches on its own, because a name another
	// source already owns (a project .claude/commands file) must not skip
	// the rest of the hook.
	on("session.start", async ($, e, next) => {
		try { await $.command.register({ name: "fusion-run", description: "Start a Fusion run with the given task", argumentHint: "<task>" }); } catch {}
		try { await $.command.register({ name: "fusion-status", description: "Show the Fusion run status (read from the sidecar's snapshot)", immediate: true }); } catch {}
		try { await $.command.register({ name: "fusion-config", description: "Configure the executor and scout model (haiku | sonnet | opus | claude-<id>)", argumentHint: "[model]", immediate: true }); } catch {}
		try { await $.command.register({ name: "fusion-doctor", description: "Diagnose the Fusion sidecar (read-only)" }); } catch {}
		try { await $.command.register({ name: "fusion-resume", description: "Report the retained run and reissue an outstanding delegation" }); } catch {}
		try { await $.command.register({ name: "fusion-stop", description: "Stop the outstanding Fusion delegation or scout", argumentHint: "[reason]", immediate: true }); } catch {}
		try { await $.command.register({ name: "fusion-clean", description: "Finish the run and release workspace ownership" }); } catch {}
		return next(e);
	});

	// The read-only surface answers from the snapshot with no model turn;
	// every gating handler catches, so a failure shows as text instead of a
	// skipped hook.
	const instruction = async (text) => { try { return { text }; } catch (error) { return { text: String(error) }; } };

	on("command.run", { command: "fusion-status" }, async ($) => { try { return { text: bandSummary(await readStatus($)), isTextDisplayOnly: true }; } catch (error) { return { text: String(error) }; } });
	on("command.run", { command: "fusion-config" }, async ($, e) => {
		try {
			const model = (e.args || "").trim();
			if (!model) {
				const status = await readStatus($);
				const current = status && status.model && status.model.modelId ? status.model.modelId : "sonnet (the default tier; no run is active)";
				return { text: `Fusion executor model: ${current}. Pick one with /fusion-config <haiku | sonnet | opus | claude-<id>>, or press c in the Fusion band.`, isTextDisplayOnly: true };
			}
			return { text: INSTRUCTIONS.config(model) };
		} catch (error) { return { text: String(error) }; }
	});
	on("command.run", { command: "fusion-run" }, async ($, e) => {
		try {
			const task = (e.args || "").trim();
			if (!task) return { text: "Type the task after the command, as in /fusion-run <what to do>, or press s in the Fusion band.", isTextDisplayOnly: true };
			return { text: INSTRUCTIONS.run(task) };
		} catch (error) { return { text: String(error) }; }
	});
	on("command.run", { command: "fusion-doctor" }, async () => instruction(INSTRUCTIONS.doctor));
	on("command.run", { command: "fusion-resume" }, async () => instruction(INSTRUCTIONS.resume));
	on("command.run", { command: "fusion-stop" }, async ($, e) => { try { return { text: INSTRUCTIONS.stop((e.args || "").trim()) }; } catch (error) { return { text: String(error) }; } });
	on("command.run", { command: "fusion-clean" }, async () => instruction(INSTRUCTIONS.clean));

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

		if (configMenuOpen) {
			const pick = (model) => { configMenuOpen = false; submit(INSTRUCTIONS.config(model)); };
			return Box({
				flexDirection: "row",
				columnGap: 2,
				children: [
					Text({ children: ["Fusion model: "] }),
					Button({ key: "fusion-haiku", label: "haiku", hotkey: "h", plain: true, dimColor: !(status && status.model && status.model.modelId === "haiku"), onPress: () => pick("haiku") }),
					Button({ key: "fusion-sonnet", label: "sonnet", hotkey: "o", plain: true, dimColor: !(status && status.model && status.model.modelId === "sonnet"), onPress: () => pick("sonnet") }),
					Button({ key: "fusion-opus", label: "opus", hotkey: "p", plain: true, dimColor: !(status && status.model && status.model.modelId === "opus"), onPress: () => pick("opus") }),
					Button({ key: "fusion-config-cancel", label: "cancel", hotkey: "c", plain: true, onPress: () => { configMenuOpen = false; redraw(); } }),
				],
			});
		}

		return Box({
			flexDirection: "row",
			columnGap: 2,
			children: [
				Text({ children: [bandSummary(status)] }),
				Button({ key: "fusion-start", label: "Start", hotkey: "s", plain: true, onPress: () => { taskInputOpen = true; configMenuOpen = false; redraw(); } }),
				Button({ key: "fusion-status", label: "Status", hotkey: "t", plain: true, onPress: async () => { $.ui.toast(bandSummary(await readStatus($))); } }),
				Button({ key: "fusion-config", label: "Model", hotkey: "c", plain: true, onPress: () => { configMenuOpen = true; taskInputOpen = false; redraw(); } }),
				Button({ key: "fusion-clean", label: "Reset", hotkey: "x", plain: true, onPress: () => submit(INSTRUCTIONS.clean) }),
			],
		});
	});
}
