import { describe, expect, test } from "bun:test";
import {
	configSelectionText,
	confirmationLine,
	currentExecutorModel,
	formatSelection,
	modelValue,
	pickerOptions,
	pickerTitle,
	roleOptions,
	statusRequest,
	supervisorLabel,
	supervisorModelPayload,
	variantChoices,
	type PickerModel,
} from "../src/opencode/model-picker.ts";

const statusText = (preferenceLine: string) => [
	"Fusion executor model configuration.",
	"Fusion mode: off.",
	"Last Fusion context hook: agent=fusion; tools=fusion_start, fusion_delegate.",
	preferenceLine,
	"Current run: no run in this session.",
	"Usage:",
	"  /fusion-config <provider>/<model> [variant]",
	"  /fusion-config list [filter]",
	"The selection splits on the first slash, so model IDs containing slashes work.",
	"The executor and the scout share the chosen model; the supervisor's model is the session's own model.",
].join("\n");

const appliedText = (scope: string, reference: string) =>
	`Fusion executor model configured for ${scope}: ${reference}. The scout uses its run's executor model; the supervisor's model stays OpenCode's own selector. {"applied":"now"}`;

describe("model picker pure logic", () => {
	test("options are sorted, categorized by provider, and carry composed descriptions", () => {
		const models: PickerModel[] = [
			{ providerID: "zai", id: "glm-5.3", name: "GLM 5.3", status: "active", variants: ["low", "medium"] },
			{ providerID: "opencode-go", id: "glm-5.3-flash", name: "Fusion flash", status: "active", variants: [] },
			{ providerID: "opencode-go", id: "big-pickle", name: "Pickle", status: "beta", variants: [] },
		];
		const options = pickerOptions(models);
		expect(options.map((option) => option.value)).toEqual(["opencode-go/big-pickle", "opencode-go/glm-5.3-flash", "zai/glm-5.3"]);
		expect(options.every((option) => option.title === option.value)).toBe(true);
		expect(options.map((option) => option.category)).toEqual(["opencode-go", "opencode-go", "zai"]);
		expect(options[0].description).toBe("Pickle · beta");
		expect(options[2].description).toBe("GLM 5.3 · variants: low, medium");
		expect(options[1].description).toBe("Fusion flash");
	});

	test("the current executor parses from the status view, including slashes, dots, and variants", () => {
		expect(currentExecutorModel([statusText("Saved executor preference: prov/org/slash-model#low.")])).toEqual({ provider: "prov", modelId: "org/slash-model", variant: "low" });
		expect(currentExecutorModel([statusText("Saved preference: openai/gpt-4.1.")])).toEqual({ provider: "openai", modelId: "gpt-4.1" });
		expect(currentExecutorModel([statusText("Saved preference: none.")])).toBeUndefined();
	});

	test("the current executor parses from the applied view in both applied scopes", () => {
		expect(currentExecutorModel([appliedText("this run", "prov/model (variant low)")])).toEqual({ provider: "prov", modelId: "model", variant: "low" });
		expect(currentExecutorModel([appliedText("the next run (a run is active in another session)", "prov/model")])).toEqual({ provider: "prov", modelId: "model" });
	});

	test("texts are scanned latest-first and nothing parseable yields undefined", () => {
		const later = appliedText("this run", "zai/glm-5.3");
		const earlier = statusText("Saved preference: opencode-go/glm-5.3-flash#low.");
		expect(currentExecutorModel([later, earlier])).toEqual({ provider: "zai", modelId: "glm-5.3" });
		expect(currentExecutorModel([statusText("none"), "unrelated text"])).toBeUndefined();
		expect(currentExecutorModel([])).toBeUndefined();
	});

	test("variant choices put the default first and encode it as the empty value", () => {
		const choices = variantChoices({ providerID: "zai", id: "glm-5.3", variants: ["low", "medium"] });
		expect(choices.map((choice) => choice.value)).toEqual(["", "low", "medium"]);
		expect(choices.map((choice) => choice.title)).toEqual(["Default (no variant)", "Variant low", "Variant medium"]);
	});

	test("the applied command text keeps the first-slash contract and one optional variant token", () => {
		expect(configSelectionText(modelValue("prov", "org/slash-model"), undefined)).toBe("prov/org/slash-model");
		expect(configSelectionText(modelValue("prov", "org/slash-model"), "low")).toBe("prov/org/slash-model low");
	});

	test("the supervisor label is honest about an unset session model", () => {
		expect(supervisorLabel(undefined)).toBe("not set");
		expect(supervisorLabel({ providerID: "opencode-go", id: "glm-5.3", variant: "low" })).toBe("opencode-go/glm-5.3#low");
		expect(pickerTitle("opencode-go/glm-5.3#low", "zai/glm-5.3")).toBe("Fusion models · supervisor: opencode-go/glm-5.3#low · executor & scout: zai/glm-5.3");
		expect(pickerTitle("not set", undefined)).toBe("Fusion models · supervisor: not set · executor & scout: none");
	});

	test("selection formatting and the confirmation line stay bounded", () => {
		expect(formatSelection({ provider: "prov", modelId: "model", variant: "low" })).toBe("prov/model#low");
		expect(formatSelection({ provider: "prov", modelId: "model" })).toBe("prov/model");
		expect(confirmationLine(appliedText("this run", "prov/model"))).toContain("Fusion executor model configured for this run: prov/model.");
		expect(confirmationLine(appliedText("this run", "prov/model")).length).toBeLessThanOrEqual(200);
		expect(confirmationLine(`${"x".repeat(300)}\nsecond line`)).toHaveLength(200);
	});

	test("the role dialog shows both roles with their current values", () => {
		const options = roleOptions("opencode-go/glm-5.3#low", "zai/glm-5.3");
		expect(options.map((option) => option.value)).toEqual(["supervisor", "executor"]);
		expect(options[0].description).toBe("current: opencode-go/glm-5.3#low · switches this session's model");
		expect(options[1].description).toBe("current: zai/glm-5.3 · Fusion's worker model (both roles share it)");
		expect(roleOptions("not set", undefined)[1].description).toBe("current: none · Fusion's worker model (both roles share it)");
	});

	test("the supervisor switch payload splits on the first slash", () => {
		expect(supervisorModelPayload("prov/org/slash-model", "low")).toEqual({ providerID: "prov", id: "org/slash-model", variant: "low" });
		expect(supervisorModelPayload("prov/model", undefined)).toEqual({ providerID: "prov", id: "model" });
		expect(supervisorModelPayload("no-slash", undefined)).toBeUndefined();
	});

	test("the auto-open detector fires once per new status output and never for history", () => {
		const entries = [
			{ id: "msg_2", text: statusText("Saved executor preference: zai/glm-5.3#low.") },
			{ id: "msg_1", text: appliedText("this run", "prov/model (variant medium)") },
		];
		expect(statusRequest(entries, undefined)).toEqual({ id: "msg_2" });
		expect(statusRequest(entries, "msg_2")).toBeUndefined();
		expect(statusRequest([{ id: "msg_1", text: appliedText("this run", "prov/model") }], undefined)).toBeUndefined();
	});
});
