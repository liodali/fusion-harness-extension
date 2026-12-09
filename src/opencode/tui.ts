import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { createElement, insert, spread, type JSX } from "@opentui/solid";
import type { Plugin } from "@opencode/plugin/tui";
import { actionLabel, elapsedLabel, formatWaitBadge, latestDelegateActivity } from "./activity-view.ts";
import { confirmationLine, configSelectionText, currentExecutorModel, formatSelection, modelValue, pickerOptions, pickerTitle, roleOptions, statusRequest, supervisorLabel, supervisorModelPayload, variantChoices, type PickerModel } from "./model-picker.ts";

/** Explicit host render primitives avoid runtime JSX imports that fail when
 * a plugin is installed under node_modules without its own UI dependencies. */
export default {
	id: "fusion",
	setup(ctx: Plugin.Context) {
		const version = /^v?(\d+)\.(\d+)\.(\d+)/.exec(ctx.app.version);
		if (version && Number(version[1]) === 2 && (Number(version[2]) < 2 || Number(version[2]) === 2 && Number(version[3]) < 5)) return;
		if (typeof ctx.ui?.slot !== "function") return;
		registerModelPicker(ctx);
		return ctx.ui.slot({
			append: "session.composer.top",
			render(input) {
				const activity = createMemo(() => latestDelegateActivity(ctx.data.session.message.list(input.sessionID)));
				const [now, setNow] = createSignal(Date.now());
				const [stopPending, setStopPending] = createSignal(false);
				const running = () => activity()?.phase === "starting" || activity()?.phase === "working" || activity()?.phase === "stopping";
				createEffect(() => {
					if (!running()) return;
					const timer = setInterval(() => setNow(Date.now()), 1000);
					onCleanup(() => clearInterval(timer));
				});
				const box = createElement("box");
				spread(box, { paddingLeft: 2, paddingBottom: 1, get visible() { return !!activity(); } });
				const openChild = () => {
					const child = activity()?.childSessionID;
					if (child && !ctx.renderer.getSelection()?.getSelectedText()) ctx.ui.router.navigate({ type: "session", sessionID: child });
				};
				const title = createElement("text");
				spread(title, { fg: ctx.theme.text.base, onMouseUp: openChild });
				insert(title, () => { const current = activity(); return current ? `Fusion · ${actionLabel(current.action)} · ${current.title}` : ""; });
				const status = createElement("text");
				spread(status, { fg: ctx.theme.text.muted, onMouseUp: openChild });
				insert(status, () => {
					const current = activity();
					if (!current) return "";
					const waiting = current.wait ? ` · ${formatWaitBadge(current.wait)}` : "";
					return `${running() ? "◌" : current.phase === "completed" ? "✓" : "·"} ${current.activity} · ${current.tools} tools · ${elapsedLabel(current.startedAt, running() ? now() : current.updatedAt)}${waiting}${current.childSessionID ? " · click to open executor" : ""}`;
				});
				// The recovery line (R4): one recommended next action, shown with
				// the card when the turn ends in a state an operator must act on.
				const recoveryRow = createElement("text");
				spread(recoveryRow, { fg: ctx.theme.text.muted, onMouseUp: openChild, get visible() { return !!activity()?.recovery; } });
				insert(recoveryRow, () => activity()?.recovery ?? "");
				insert(box, title);
				insert(box, status);
				insert(box, recoveryRow);
				const stopButton = createElement("text");
				spread(stopButton, { fg: ctx.theme.text.feedback.warning.base, get visible() { const phase = activity()?.phase; return !!phase && !["completed", "stopped", "failed"].includes(phase); }, onMouseUp() {
					if (stopPending() || ctx.renderer.getSelection()?.getSelectedText()) return;
					setStopPending(true);
					void ctx.client.session.command({ sessionID: input.sessionID, name: "fusion-stop", text: "Stop button" }).catch(() => { ctx.ui.toast.show({ title: "Fusion run stop could not be requested", message: "Use /fusion-stop or inspect /fusion-status.", variant: "error" }); }).finally(() => setStopPending(false));
				} });
				insert(stopButton, () => stopPending() ? "[Requesting stop…]" : "[Stop run]");
				insert(box, stopButton);
				// OpenTUI's primitive factory declares BaseRenderable; the host
				// mounts this concrete box as its native element.
				return box as unknown as JSX.Element;
			},
		});
	},
} satisfies Plugin.Definition;

/** The interactive model picker (`/fusion-models`, also in the command
 * palette; `/fusion-config` with no arguments opens it too). The dialog and
 * keymap surfaces are newer than the slot this plugin already consumes, so
 * both are capability-checked: a host without them keeps the text contract
 * (`/fusion-config list` plus an explicit selection) and nothing is
 * registered. BOTH roles are configurable: the supervisor through the
 * host's session model switch, the executor and scout (which share one
 * model) through the /fusion-config command. */
function registerModelPicker(ctx: Plugin.Context): void {
	if (typeof ctx.keymap?.layer !== "function" || typeof ctx.ui?.dialog?.select !== "function") return;
	ctx.keymap.layer(() => ({
		commands: [{
			id: "fusion.models",
			title: "Fusion: select models",
			description: "Pick the supervisor's session model or Fusion's executor & scout model from the host catalog.",
			palette: true,
			slash: { name: "fusion-models" },
			run: () => {
				const route = ctx.ui.router.current();
				if (route?.type !== "session" || !route.sessionID) {
					ctx.ui.toast.show({ title: "Fusion models", message: "Open a session first: the model configuration is per session.", variant: "info" });
					return;
				}
				void openModelPicker(ctx, route.sessionID);
			},
		}],
	}));
	mountConfigWatcher(ctx);
}

/** `/fusion-config` with no arguments publishes its status text and, in an
 * interactive TUI with the dialog surface, that output also opens the
 * picker — the command stays the text contract for serve/API contexts
 * while the default interactive experience is the dialog. The watcher lives
 * at PLUGIN-SETUP scope, NOT inside the slot render: the host re-invokes
 * the render on store changes, which disposes and re-creates render-scope
 * effects and would re-baseline them past the very output that should
 * trigger (observed live). A setup-scope effect observes every session's
 * config outputs; the baseline is per session, and the dialog only opens
 * for the session this window is actually viewing. */
function mountConfigWatcher(ctx: Plugin.Context): void {
	const processed = new Map<string, string>();
	const opening = new Set<string>();
	createEffect(() => {
		const sessions = ctx.data.session.list() ?? [];
		for (const session of sessions) {
			if (typeof session?.id !== "string" || !session.id) continue;
			const entries = inboxConfigEntries(ctx, session.id);
			const baseline = processed.get(session.id) ?? entries.find((entry) => entry.text.startsWith("Fusion executor model configuration."))?.id ?? "";
			const request = statusRequest(entries, baseline || undefined);
			processed.set(session.id, request ? request.id : baseline);
			if (!request || opening.has(session.id)) continue;
			const route = ctx.ui.router.current();
			if (route?.type !== "session" || route.sessionID !== session.id) continue;
			opening.add(session.id);
			void openModelPicker(ctx, session.id).finally(() => { opening.delete(session.id); });
		}
	});
}

/** One picker session for a role: read the catalog and both roles' current
 * values, select a model (plus a variant when the model declares them), and
 * apply it through ONE authoritative path per role — the supervisor through
 * the host's session model switch, the executor and scout through the
 * /fusion-config command, so catalog validation and persistence stay
 * server-side. */
async function openModelPicker(ctx: Plugin.Context, sessionID: string): Promise<void> {
	const notify = (message: string, variant: "info" | "success" | "warning" | "error") => ctx.ui.toast.show({ title: "Fusion models", message, variant });
	let catalog: PickerModel[];
	try {
		const listed = await ctx.client.model.list();
		const entries = Array.isArray(listed?.data) ? listed.data : [];
		catalog = entries
			.filter((entry) => entry?.enabled !== false)
			.map((entry) => ({ providerID: String(entry.providerID), id: String(entry.id), name: typeof entry.name === "string" ? entry.name : undefined, status: typeof entry.status === "string" ? entry.status : undefined, variants: (entry.variants ?? []).map((candidate) => typeof candidate?.id === "string" ? candidate.id : "").filter(Boolean) }));
	} catch (error) {
		notify(`The host catalog could not be read: ${error instanceof Error ? error.message : String(error)}`, "error");
		return;
	}
	if (!catalog.length) {
		notify("No enabled models in the host catalog. Configure credentials, then retry.", "warning");
		return;
	}
	const executor = currentExecutorModel(inboxConfigEntries(ctx, sessionID).map((entry) => entry.text));
	const supervisor = supervisorLabel(ctx.data.session.get(sessionID)?.model);
	const role = await ctx.ui.dialog.select({
		title: pickerTitle(supervisor, executor ? formatSelection(executor) : undefined),
		options: roleOptions(supervisor, executor ? formatSelection(executor) : undefined),
	});
	if (!role) return;
	// The current-model marker, normalized across the two roles' shapes: the
	// supervisor's ModelRef from the session, the executor's selection from
	// the saved preference.
	const current: { providerID: string; id: string; variant?: string } | undefined = role === "supervisor"
		? ctx.data.session.get(sessionID)?.model
		: executor ? { providerID: executor.provider, id: executor.modelId, ...(executor.variant ? { variant: executor.variant } : {}) } : undefined;
	const currentModel = current ? modelValue(current.providerID, current.id) : undefined;
	const picked = await ctx.ui.dialog.select({
		title: role === "supervisor" ? "Supervisor model — switches this session's model" : "Executor & scout model",
		options: pickerOptions(catalog),
		current: currentModel,
	});
	if (!picked) return;
	const model = catalog.find((entry) => modelValue(entry.providerID, entry.id) === picked);
	let variant: string | undefined;
	if (model && model.variants.length) {
		const chosen = await ctx.ui.dialog.select({
			title: `Variant for ${picked}`,
			options: variantChoices(model),
			current: current && modelValue(current.providerID, current.id) === picked ? current.variant ?? "" : "",
		});
		if (chosen === undefined) return;
		variant = chosen || undefined;
	}
	if (role === "supervisor") {
		const payload = supervisorModelPayload(picked, variant);
		if (!payload) {
			notify(`The selection "${picked}" is not a valid provider/model reference.`, "error");
			return;
		}
		try {
			await ctx.client.session.switchModel({ sessionID, model: payload });
		} catch (error) {
			notify(`The supervisor model could not be switched: ${error instanceof Error ? error.message : String(error)}`, "error");
			return;
		}
		notify(`Supervisor model set: ${picked}${variant ? ` (variant ${variant})` : ""}.`, "success");
		return;
	}
	const before = inboxConfigEntries(ctx, sessionID)[0];
	try {
		await ctx.client.session.command({ sessionID, name: "fusion-config", text: configSelectionText(picked, variant) });
	} catch (error) {
		notify(`The selection could not be applied: ${error instanceof Error ? error.message : String(error)} Use /fusion-config ${picked} directly.`, "error");
		return;
	}
	// The command publishes its own confirmation into the session inbox;
	// surface its first line so an invalid selection reports the server's
	// validation message, not a guessed success.
	const applied = await waitForConfigOutput(ctx, sessionID, before);
	notify(applied ?? `Executor & scout selection sent: ${picked}${variant ? ` (variant ${variant})` : ""}.`, applied ? "success" : "info");
}

/** The /fusion-config outputs in the session inbox (description prefix
 * "Fusion config"), latest-first. */
function inboxConfigEntries(ctx: Plugin.Context, sessionID: string): { id: string; text: string }[] {
	const inbox = ctx.data.session.pending.list(sessionID) ?? [];
	return inbox
		.filter((entry): entry is Extract<typeof entry, { type: "synthetic" }> => entry?.type === "synthetic" && typeof entry.id === "string" && String(entry.payload?.description ?? "").startsWith("Fusion config"))
		.map((entry) => ({ id: String(entry.id), text: String(entry.payload?.text ?? "") }))
		.reverse();
}

/** Bounded wait for the command's published output so the toast can quote
 * the server's own confirmation or validation failure. */
async function waitForConfigOutput(ctx: Plugin.Context, sessionID: string, before: { id: string; text: string } | undefined): Promise<string | undefined> {
	for (let attempt = 0; attempt < 20; attempt++) {
		await new Promise((resolve) => setTimeout(resolve, 200));
		try { await ctx.data.session.pending.sync(sessionID); } catch { /* the next list read stays the fallback */ }
		const fresh = inboxConfigEntries(ctx, sessionID).find((entry) => !before || entry.id !== before.id);
		if (fresh) return confirmationLine(fresh.text);
	}
	return undefined;
}
