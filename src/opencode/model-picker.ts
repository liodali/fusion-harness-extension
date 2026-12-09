/** Pure logic for the OpenCode TUI model picker (`/fusion-models`): catalog
 * option construction, the current executor value parsed from the
 * /fusion-config command's own published output, variant handling, and the
 * selection argument the picker applies through that command. Host SDK types
 * stay out of this module so every rule is unit-testable headlessly;
 * tui.ts maps these results onto the dialog surfaces it capability-checks. */

export interface PickerModel {
	providerID: string;
	id: string;
	name?: string;
	status?: string;
	variants: string[];
}

export interface PickerOption {
	value: string;
	title: string;
	description?: string;
	category?: string;
}

export interface ModelSelection {
	provider: string;
	modelId: string;
	variant?: string;
}

export function modelValue(providerID: string, id: string): string {
	return `${providerID}/${id}`;
}

export function formatSelection(selection: ModelSelection): string {
	return `${selection.provider}/${selection.modelId}${selection.variant ? `#${selection.variant}` : ""}`;
}

/** The supervisor's label from the session's model reference. A session
 * without a model (or a host that does not expose one) is honestly "not
 * set". The supervisor's model is the session's own: the picker switches
 * it through the host's session model switch, distinct from OpenCode's
 * native picker. */
export function supervisorLabel(model: { providerID: string; id: string; variant?: string } | undefined): string {
	return model ? `${model.providerID}/${model.id}${model.variant ? `#${model.variant}` : ""}` : "not set";
}

export function pickerTitle(supervisor: string, executor: string | undefined): string {
	return `Fusion models · supervisor: ${supervisor} · executor & scout: ${executor ?? "none"}`;
}

/** Catalog options for the executor & scout selection: one option per
 * model, categorized by provider so the dialog groups them, sorted for
 * stable listing. */
export function pickerOptions(models: PickerModel[]): PickerOption[] {
	return [...models]
		.sort((a, b) => modelValue(a.providerID, a.id).localeCompare(modelValue(b.providerID, b.id)))
		.map((model) => {
			const detail = [model.name, model.status && model.status !== "active" ? model.status : undefined, model.variants.length ? `variants: ${model.variants.join(", ")}` : undefined]
				.filter((part): part is string => !!part)
				.join(" · ");
			return { value: modelValue(model.providerID, model.id), title: modelValue(model.providerID, model.id), ...(detail ? { description: detail } : {}), category: model.providerID };
		});
}

/** The current executor selection, parsed from the /fusion-config output the
 * command already publishes into the session inbox. All pinned spellings
 * are accepted — the status view writes `Saved preference: prov/model#variant.`
 * (and, since the role-aware summary, `Saved executor preference: …`) and
 * the applied view writes `Fusion executor model configured for …: prov/model
 * (variant v). The scout uses …`. Model IDs may contain slashes and dots,
 * so every parse anchors on the sentence end, not the first punctuation.
 * Texts arrive latest-first; the first parseable line wins. */
export function currentExecutorModel(configTexts: string[]): ModelSelection | undefined {
	for (const text of configTexts) {
		const applied = /: (.+?)\. The scout uses/.exec(text);
		if (applied) {
			const variant = / \(variant ([^)]+)\)$/.exec(applied[1]);
			const reference = variant ? applied[1].slice(0, applied[1].length - variant[0].length) : applied[1];
			const selection = parseSelection(reference);
			if (selection) return variant ? { ...selection, variant: variant[1] } : selection;
		}
		const saved = /^Saved (?:executor )?preference: (.+)\.$/m.exec(text);
		if (saved && saved[1] !== "none") {
			const [reference, variant] = saved[1].split("#");
			const selection = parseSelection(reference);
			if (selection) return variant ? { ...selection, variant } : selection;
		}
	}
	return undefined;
}

/** Split `provider/model` on the FIRST slash — the same rule the
 * /fusion-config command applies, so model IDs containing slashes work. */
function parseSelection(reference: string): ModelSelection | undefined {
	const slash = reference.indexOf("/");
	if (slash <= 0 || slash >= reference.length - 1) return undefined;
	return { provider: reference.slice(0, slash), modelId: reference.slice(slash + 1) };
}

/** Variant choices for a picked model: the default (no variant) first, then
 * each declared variant. The empty value means "no variant". */
export function variantChoices(model: PickerModel): PickerOption[] {
	return [{ value: "", title: "Default (no variant)" }, ...model.variants.map((variant) => ({ value: variant, title: `Variant ${variant}` }))];
}

/** The /fusion-config argument that applies a picker selection. The command
 * splits on the first slash and takes one optional variant token. */
export function configSelectionText(value: string, variant: string | undefined): string {
	return `${value}${variant ? ` ${variant}` : ""}`;
}

/** The one-line confirmation for an applied selection, taken from the
 * command's published output when it arrives. */
export function confirmationLine(text: string): string {
	return (text.split("\n")[0] ?? "").slice(0, 200);
}

/** The role dialog's options: Fusion configures BOTH roles on OpenCode —
 * the supervisor through the host's session model switch, the executor and
 * scout (which share one model) through the /fusion-config command. */
export function roleOptions(supervisor: string, executor: string | undefined): PickerOption[] {
	return [
		{ value: "supervisor", title: "Supervisor", description: `current: ${supervisor} · switches this session's model` },
		{ value: "executor", title: "Executor & scout", description: `current: ${executor ?? "none"} · Fusion's worker model (both roles share it)` },
	];
}

/** The supervisor switch payload: the host's switchModel takes the model
 * reference split into fields, so the same first-slash rule applies. */
export function supervisorModelPayload(value: string, variant: string | undefined): { providerID: string; id: string; variant?: string } | undefined {
	const selection = parseSelection(value);
	if (!selection) return undefined;
	return { providerID: selection.provider, id: selection.modelId, ...(variant ? { variant } : {}) };
}

/** Auto-open detection: a NEWEST /fusion-config status output (the no-argument
 * shape — the applied and list outputs start with different lines) that
 * appeared after the last-seen id. The TUI opens the picker for it; entries
 * from before the watcher mounted never trigger. */
export function statusRequest(entries: { id: string; text: string }[], lastSeenId: string | undefined): { id: string } | undefined {
	const newest = entries.find((entry) => entry.text.startsWith("Fusion executor model configuration."));
	if (!newest || newest.id === lastSeenId) return undefined;
	return { id: newest.id };
}
