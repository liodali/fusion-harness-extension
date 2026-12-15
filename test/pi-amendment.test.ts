import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FusionController } from "../src/core/controller.ts";
import register from "../src/index.ts";

const saved = { agent: process.env.PI_CODING_AGENT_DIR, ownership: process.env.FUSION_OWNERSHIP_DIR };
let root: string;

beforeAll(async () => {
	root = await realpath(await mkdtemp(join(tmpdir(), "fusion-amend-")));
	process.env.PI_CODING_AGENT_DIR = join(root, "agent");
	process.env.FUSION_OWNERSHIP_DIR = join(root, "ownership");
	await mkdir(join(root, "project"), { recursive: true });
});

afterAll(async () => {
	for (const [name, value] of [["PI_CODING_AGENT_DIR", saved.agent], ["FUSION_OWNERSHIP_DIR", saved.ownership]] as const) {
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	}
	await rm(root, { recursive: true, force: true });
});

function controller() {
	return new FusionController({ runActive: false, phase: "idle", settleNudges: 0, delegating: false, executed: false, revisions: 0, finalFixUsed: false, resumePending: false, scoutCalls: 0 });
}

function turn(subject: FusionController, action: "execute" | "revise") {
	const error = subject.beginDelegation(action);
	if (error) return { error };
	const prompt = subject.delegationPrompt(action, "change it");
	subject.completeDelegation();
	subject.clearPending();
	subject.endDelegation(action);
	return { prompt };
}

test("an amendment before the first turn joins the task without granting a revision", () => {
	const subject = controller();
	subject.start("add a login page");
	subject.amend("use dark colors");
	expect(subject.state.originalTask).toContain("add a login page");
	expect(subject.state.originalTask).toContain("use dark colors");
	expect(subject.state.amendmentPending).toBe(false);
});

test("the revision applying an amendment is free, even at the revision limit", () => {
	const subject = controller();
	subject.start("task");
	turn(subject, "execute");
	for (let i = 0; i < 3; i++) turn(subject, "revise");
	expect(turn(subject, "revise").error).toContain("Revision limit");
	subject.amend("also this");
	expect(turn(subject, "revise").prompt).toContain("# Amendment");
	expect(subject.state.revisions).toBe(3);
	expect(turn(subject, "revise").error).toContain("Revision limit");
});

test("a final fix applies a pending amendment", () => {
	const subject = controller();
	subject.start("task");
	turn(subject, "execute");
	subject.amend("also this");
	expect(subject.beginDelegation("final_fix")).toBeUndefined();
	expect(subject.state.amendmentPending).toBe(false);
	expect(subject.state.revisions).toBe(0);
});

test("an amendment revise and a normal revise with the same brief get different request keys", () => {
	const subject = new FusionController(controller().state, { now: () => 0, newRunId: () => "run", newRequestId: (action, brief, revision) => `${action}:${revision}:${brief}` });
	subject.start("task");
	turn(subject, "execute");
	subject.amend("also this");
	const amendmentKey = subject.requestIdFor("revise", "same brief");
	subject.state.amendmentPending = false;
	expect(subject.requestIdFor("revise", "same brief")).not.toBe(amendmentKey);
});

test("a restored run keeps its pending amendment", () => {
	const subject = controller();
	subject.restore({ task: "t", brief: "b", revisions: 3, manifest: { state: { amendmentPending: true } } }, false);
	expect(subject.beginDelegation("revise")).toBeUndefined();
});

test("a turn that never reached the executor keeps the amendment", () => {
	const subject = controller();
	subject.start("task");
	turn(subject, "execute");
	subject.amend("also this");
	expect(subject.beginDelegation("revise")).toBeUndefined();
	subject.failBeforeSubmission();
	expect(subject.state.amendmentPending).toBe(true);
});

test("Pi input typed while the agent is working amends the run", async () => {
	const commands: Record<string, (args: string, ctx: unknown) => Promise<void>> = {};
	const hooks: Record<string, (event: unknown, ctx: unknown) => Promise<{ action: string; text?: string }>> = {};
	register({
		registerTool() {}, registerCommand: (name: string, command: { handler: (typeof commands)[string] }) => { commands[name] = command.handler; },
		on: (name: string, handler: (typeof hooks)[string]) => { hooks[name] = handler; },
		setModel: async () => true, setThinkingLevel() {}, getThinkingLevel: () => "medium", getActiveTools: () => [], setActiveTools() {}, sendUserMessage() {},
	} as never);
	const model = (id: string, output: number) => ({ provider: "anthropic", id, name: id, reasoning: true, cost: { input: 1, output, cacheRead: 0, cacheWrite: 0 } });
	const ctx = {
		cwd: join(root, "project"), hasUI: true, scopedModels: [], modelRegistry: { getAvailable: () => [model("claude-opus-5", 25), model("claude-haiku-5", 5)] },
		sessionManager: { getSessionId: () => "s1" }, waitForIdle: async () => {}, ui: { notify() {}, setWidget() {}, theme: { fg: (_: string, text: string) => text, bold: (text: string) => text } },
	};
	await commands["fusion-config"]("supervisor anthropic/claude-opus-5", ctx);
	await commands["fusion-config"]("executor anthropic/claude-haiku-5", ctx);
	await commands["fusion-mode"]("on", ctx);
	const first = await hooks.input({ source: "interactive", text: "add a login page" }, ctx);
	expect(first.text).toContain("# Task\nadd a login page");
	for (const streamingBehavior of ["steer", "followUp"]) {
		const amended = await hooks.input({ source: "interactive", text: "use dark colors", streamingBehavior }, ctx);
		expect(amended.action).toBe("transform");
		expect(amended.text).toStartWith("[Fusion amendment]");
	}
	const image = await hooks.input({ source: "interactive", text: "see this", images: [{ type: "image" }], streamingBehavior: "steer" }, ctx);
	expect(image.action).toBe("handled");
	const idle = await hooks.input({ source: "interactive", text: "a different task" }, ctx);
	expect(idle.text).toContain("# Task\na different task");
});
