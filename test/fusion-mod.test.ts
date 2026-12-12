import { beforeAll, describe, expect, test } from "bun:test";
import { bandSummary, DEFAULT_MODELS, INSTRUCTIONS, isInside, isRiskyCommand, MODE_CONTEXT, parseConfigArgs, parseStatusSnapshot, register, resetStatusCache } from "../hooks/register.js";

interface Recorded {
	events: { event: string; matcher: Record<string, unknown> | undefined; handler: (a: unknown, b: unknown, next: (value: unknown) => unknown) => Promise<unknown> }[];
	commands: { name: string; immediate?: boolean }[];
	promptSubmits: { text: string; asUser?: boolean }[];
	toasts: string[];
	reads: string[];
	invalidates: number[];
}

function recordedSetup(statusText?: string, files: Record<string, string> = {}) {
	resetStatusCache();
	const recorded: Recorded = { events: [], commands: [], promptSubmits: [], toasts: [], reads: [], invalidates: [] };
	const on = (event: string, matcherOrHandler: Record<string, unknown> | ((a: unknown, b: unknown, next: (value: unknown) => unknown) => Promise<unknown>), maybeHandler?: (a: unknown, b: unknown, next: (value: unknown) => unknown) => Promise<unknown>) => {
		const handler = maybeHandler ?? (matcherOrHandler as (a: unknown, b: unknown, next: (value: unknown) => unknown) => Promise<unknown>);
		const matcher = maybeHandler ? (matcherOrHandler as Record<string, unknown>) : undefined;
		recorded.events.push({ event, matcher, handler });
	};
	register(on as Parameters<typeof register>[0]);
	const sessionStart = recorded.events.find((entry) => entry.event === "session.start")!;
	const $ = {
		command: { register: async (definition: { name: string; immediate?: boolean }) => { recorded.commands.push(definition); } },
		fs: {
			read: async (path: string) => {
				recorded.reads.push(path);
				const text = path.endsWith("fusion-status.json") ? statusText : files[path.replace("/repo/", "")];
				if (text === undefined) throw new Error("missing");
				return text;
			},
			write: async (path: string, data: string) => { files[path.replace("/repo/", "")] = data; },
			exists: async (path: string) => path === "/repo/.git",
		},
		session: { root: async () => "/repo", model: async () => "claude-opus-5-5" },
		prompt: { submit: async (submission: { text: string; asUser?: boolean }) => { recorded.promptSubmits.push(submission); } },
		ui: {
			invalidate: () => { recorded.invalidates.push(Date.now()); },
			toast: (text: string) => { recorded.toasts.push(text); },
			ask: async (question: string): Promise<string> => { recorded.toasts.push(`ask: ${question}`); return "Refuse"; },
			resolve: () => ({
				Box: (props: Record<string, unknown>) => ({ kind: "Box", ...props }),
				Text: (props: Record<string, unknown>) => ({ kind: "Text", ...props }),
				Button: (props: Record<string, unknown>) => ({ kind: "Button", ...props }),
				Input: (props: Record<string, unknown>) => ({ kind: "Input", ...props }),
			}),
		},
	};
	const next = (value: unknown) => value;
	const commandEntry = (name: string) => recorded.events.find((entry) => entry.event === "command.run" && (entry.matcher as { command: string } | undefined)?.command === name)!;
	const commandHandler = (name: string) => commandEntry(name).handler;
	const renderEntry = recorded.events.find((entry) => entry.event === "ui.render" && (entry.matcher as { component: string } | undefined)?.component === "AbovePrompt")!;
	const render = renderEntry.handler;
	return { recorded, files, $, next, sessionStart, commandEntry, commandHandler, render, renderEntry };
}

const snapshot = JSON.stringify({ runId: "run-1234678", phase: "executing", executed: false, revisions: 0, finalFixUsed: false, scoutCalls: 1, model: { provider: "anthropic", modelId: "sonnet" }, pending: { action: "execute", requestId: "Fusion execute req-1" }, updatedAt: "2026-12-12T00:00:00.000Z" });

describe("the Fusion mod", () => {
	test("session.start registers all eight commands with literal names and the right immediate flags", async () => {
		const { recorded, $, next, sessionStart } = recordedSetup();
		await sessionStart.handler($, {}, next);
		expect(recorded.commands.map((command) => command.name).sort()).toEqual(["fusion", "fusion-clean", "fusion-config", "fusion-doctor", "fusion-resume", "fusion-run", "fusion-status", "fusion-stop"]);
		expect(recorded.commands.filter((command) => command.immediate).map((command) => command.name).sort()).toEqual(["fusion", "fusion-config", "fusion-status", "fusion-stop"]);
	});

	test("a taken command name never skips the rest of the registrations", async () => {
		const { recorded, $, next, sessionStart } = recordedSetup();
		$.command.register = async (definition: { name: string }) => { if (definition.name === "fusion-run") throw new Error("/fusion-run refused: taken"); recorded.commands.push(definition); };
		await sessionStart.handler($, {}, next);
		expect(recorded.commands).toHaveLength(7);
	});

	test("fusion-status answers from the snapshot with no model turn", async () => {
		const { recorded, $, next, commandEntry } = recordedSetup(snapshot);
		const result = (await commandEntry("fusion-status").handler($, { args: "" }, next)) as { text: string; isTextDisplayOnly?: boolean };
		expect(result.isTextDisplayOnly).toBe(true);
		expect(result.text).toContain("executing");
		expect(result.text).toContain("run-1234");
		expect(result.text).toContain("sonnet");
		expect(result.text).toContain("pending execute");
	});

	test("fusion-run submits the start instruction as a prompt; without a task it hints instead", async () => {
		const { recorded, $, next, commandEntry } = recordedSetup();
		expect(await commandEntry("fusion-run").handler($, { args: "fix the login bug" }, next)).toEqual({});
		expect(recorded.promptSubmits[0].text).toContain("fusion_start");
		expect(recorded.promptSubmits[0].text).toContain("fix the login bug");
		const withoutTask = (await commandEntry("fusion-run").handler($, { args: "" }, next)) as { text: string; isTextDisplayOnly?: boolean };
		expect(withoutTask.text).toContain("/fusion-run <what to do>");
		expect(recorded.promptSubmits).toHaveLength(1);
	});

	test("fusion-config saves each role separately with no model turn", async () => {
		const { recorded, files, $, next, commandEntry } = recordedSetup();
		const configure = async (args: string) => ((await commandEntry("fusion-config").handler($, { args }, next)) as { text: string }).text;
		expect(await configure("opus")).toContain("executor    opus");
		expect(await configure("scout sonnet")).toContain("scout       sonnet");
		expect(JSON.parse(files[".claude/fusion-config.json"])).toEqual({ executor: "opus", scout: "sonnet" });
		expect(await configure("executor default")).toContain("executor    sonnet (default)");
		expect(await configure("gpt-5")).toContain("Use /fusion-config");
		expect(await configure("")).toContain("supervisor  claude-opus-5-5");
		expect(recorded.promptSubmits).toHaveLength(0);
		expect(parseConfigArgs("supervisor opus")).toBeUndefined();
	});

	test("the chosen role model is applied to the Fusion agents and to no other", async () => {
		const { recorded, $ } = recordedSetup(undefined, { ".claude/fusion-config.json": JSON.stringify({ executor: "opus" }) });
		const hook = recorded.events.find((entry) => entry.event === "tool.call" && (entry.matcher as { tool: string }).tool === "Agent")!;
		const launch = (input: Record<string, unknown>) => hook.handler($, input, (value: unknown) => value) as Promise<{ model?: string }>;
		expect((await launch({ subagent_type: "fusion-claudecode:fusion-executor", model: "haiku" })).model).toBe("opus");
		expect((await launch({ subagent_type: "fusion-claudecode:fusion-scout" })).model).toBeUndefined();
		expect((await launch({ subagent_type: "general-purpose" })).model).toBeUndefined();
	});

	test("Fusion mode refuses the supervisor's edits, not the executor's, until takeover or off", async () => {
		const { recorded, $, next, commandEntry } = recordedSetup();
		const hook = recorded.events.find((entry) => entry.event === "tool.call" && (entry.matcher as { tool: string }).tool === "Edit")!;
		const prompt = recorded.events.find((entry) => entry.event === "prompt.submit")!;
		const edit = (input: Record<string, unknown>) => hook.handler($, input, () => "ran") as Promise<unknown>;
		const context = async () => ((await prompt.handler($, { text: "add a flag" }, next)) as { context?: string[] }).context;
		const fusion = (args: string) => commandEntry("fusion").handler($, { args }, next);
		const inside = { file_path: "/repo/src/a.ts" };

		expect(await edit(inside)).toBe("ran");
		await fusion("on");
		expect((await edit(inside) as { deny: string }).deny).toContain("Fusion mode is on");
		expect(await context()).toEqual([MODE_CONTEXT]);
		expect(await edit({ ...inside, agentId: "agent-1" })).toBe("ran");
		expect(await edit({ file_path: "/tmp/notes.md" })).toBe("ran");
		await fusion("takeover");
		expect(await edit(inside)).toBe("ran");
		expect(await context()).toBeUndefined();
		await fusion("on");
		expect(typeof await edit(inside)).toBe("object");
		await fusion("off");
		expect(await edit(inside)).toBe("ran");

		expect(isInside("/repo", "/repo/../other/a.ts")).toBe(false);
		expect(isInside("/repo", "/repository/a.ts")).toBe(false);
		expect(isInside("/repo", "src/a.ts")).toBe(true);
	});

	test("the remaining commands submit their instructions", async () => {
		const { recorded, $, next, commandEntry } = recordedSetup();
		for (const [name, args] of [["fusion-doctor", ""], ["fusion-resume", ""], ["fusion-stop", "wrong brief"], ["fusion-clean", ""]]) await commandEntry(name).handler($, { args }, next);
		expect(recorded.promptSubmits.map((submission) => submission.text)).toEqual([INSTRUCTIONS.doctor, INSTRUCTIONS.resume, INSTRUCTIONS.stop("wrong brief"), INSTRUCTIONS.clean]);
	});

	test("the mod's default models match the plugin's agent files", async () => {
		const { readFile } = await import("node:fs/promises");
		for (const role of ["executor", "scout"] as const) expect(await readFile(`agents/fusion-${role}.md`, "utf8")).toContain(`model: ${DEFAULT_MODELS[role]}\n`);
	});

	test("the band draws the summary with its four buttons and the Status button toasts for free", async () => {
		const { recorded, $, next, renderEntry } = recordedSetup(snapshot);
		const tree = (await renderEntry.handler($, { component: "AbovePrompt" }, next)) as { kind: string; children: unknown[] };
		expect(tree.kind).toBe("Box");
		const flat = JSON.stringify(tree);
		expect(flat).toContain("run-1234");
		expect(flat).toContain("pending execute");
		for (const key of ["fusion-start", "fusion-status", "fusion-config", "fusion-clean"]) expect(flat).toContain(`"key":"${key}"`);
		const statusButton = (tree.children as { kind: string; key?: string; onPress?: () => unknown }[]).find((child) => child.kind === "Button" && child.key === "fusion-status")!;
		await statusButton.onPress!();
		expect(recorded.toasts[0]).toContain("executing");
		expect(recorded.promptSubmits).toHaveLength(0);
	});

	test("the Models button opens the menu and a pick saves the role's model", async () => {
		const { recorded, files, $, next, renderEntry } = recordedSetup(snapshot);
		type Tree = { children: { kind: string; key?: string; onPress?: () => unknown }[] };
		const draw = async () => (await renderEntry.handler($, { component: "AbovePrompt" }, next)) as Tree;
		const press = async (key: string) => { await (await draw()).children.find((child) => child.key === key)!.onPress!(); };
		await press("fusion-config");
		await press("fusion-role");
		await press("fusion-opus");
		expect(JSON.parse(files[".claude/fusion-config.json"])).toEqual({ scout: "opus" });
		expect(recorded.promptSubmits).toHaveLength(0);
	});

	test("the Start button opens the task input and submitting it starts the run instruction", async () => {
		const { recorded, $, next, renderEntry } = recordedSetup(snapshot);
		const band = (await renderEntry.handler($, { component: "AbovePrompt" }, next)) as { children: { kind: string; key?: string; onPress?: () => unknown }[] };
		const start = band.children.find((child) => child.kind === "Button" && child.key === "fusion-start")!;
		await start.onPress!();
		const inputTree = (await renderEntry.handler($, { component: "AbovePrompt" }, next)) as { children: { kind: string; key?: string; onSubmit?: (text: string) => void }[] };
		const input = inputTree.children.find((child) => child.kind === "Input" && child.key === "fusion-task")!;
		input.onSubmit!("refactor the auth module");
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(recorded.promptSubmits).toHaveLength(1);
		expect(recorded.promptSubmits[0].text).toContain("fusion_start");
		expect(recorded.promptSubmits[0].text).toContain("refactor the auth module");
		expect(recorded.promptSubmits[0].asUser).toBe(true);
	});

	test("parseStatusSnapshot and bandSummary are honest about junk and absence", () => {
		expect(parseStatusSnapshot(null)).toBeUndefined();
		expect(parseStatusSnapshot("junk")).toBeUndefined();
		expect(parseStatusSnapshot({ runId: "" })).toBeUndefined();
		expect(bandSummary(undefined)).toBe("Fusion: no run in this workspace");
		expect(bandSummary(parseStatusSnapshot(JSON.parse(snapshot)))).toContain("Fusion: executing · run run-1234");
	});

	test("the manual-approve guard holds risky commands only during an active run", async () => {
		const guardSetup = (options: { statusText?: string; answer?: string | Error }) => {
			const setup = recordedSetup(options.statusText);
			const asked: string[] = [];
			const nextCalls: unknown[] = [];
			setup.$.ui.ask = async (question: string) => {
				asked.push(question);
				if (options.answer instanceof Error) throw options.answer;
				return options.answer ?? "Refuse";
			};
			const guard = setup.recorded.events.find((entry) => entry.event === "tool.call" && (entry.matcher as { tool: string } | undefined)?.tool === "Bash")!;
			const run = (command: string) => guard.handler(setup.$, { command }, (value: unknown) => { nextCalls.push(value); return value; });
			return { asked, nextCalls, run };
		};

		const risky = "rm -rf build";
		const safe = "ls -la";

		// A risky command during an active run asks, and only Run it proceeds.
		const refused = guardSetup({ statusText: snapshot, answer: "Refuse" });
		const denied = (await refused.run(risky)) as { deny: string };
		expect(refused.asked).toHaveLength(1);
		expect(refused.asked[0]).toContain("Fusion manual approve");
		expect(denied.deny).toContain("declined this command");
		expect(refused.nextCalls).toHaveLength(0);

		const approved = guardSetup({ statusText: snapshot, answer: "Run it" });
		await approved.run(risky);
		expect(approved.nextCalls).toHaveLength(1);

		// A dismissed or unanswered question keeps the safe default.
		const dismissed = guardSetup({ statusText: snapshot, answer: new Error("dismissed") });
		expect(((await dismissed.run(risky)) as { deny: string }).deny).toContain("declined");

		// Safe commands never ask, and risky commands outside a run stay with
		// Claude Code's own permission flow.
		const safeRun = guardSetup({ statusText: snapshot, answer: "Refuse" });
		await safeRun.run(safe);
		expect(safeRun.asked).toHaveLength(0);
		expect(safeRun.nextCalls).toHaveLength(1);

		const outsideRun = guardSetup({ statusText: undefined, answer: "Refuse" });
		await outsideRun.run(risky);
		expect(outsideRun.asked).toHaveLength(0);
		expect(outsideRun.nextCalls).toHaveLength(1);
	});

	test("isRiskyCommand matches the destructive patterns and nothing else", () => {
		for (const command of ["rm -rf build", "rm -r build", "git reset --hard origin/main", "git push origin main --force", "git clean -fd", "chmod -R 777 .", "sudo make install"]) expect(isRiskyCommand(command)).toBe(true);
		for (const command of ["rm build", "git reset --soft HEAD~1", "git push origin main", "git status", "chmod +x script.sh", "ls -la"]) expect(isRiskyCommand(command)).toBe(false);
	});

	test("the Fusion mode ships as a plugin output style with the protocol armed", async () => {
		const { readFile } = await import("node:fs/promises");
		const style = await readFile("output-styles/fusion.md", "utf8");
		expect(style).toContain("name: fusion");
		expect(style).toContain("description:");
		expect(style).toContain("You are the Fusion supervisor");
		expect(style).toContain("fusion_delegate");
		expect(style).toContain("fusion_reconcile");
		expect(style).toContain("fusion_reset");
		expect(style).toContain("/fusion-config");
	});
});

describe("the Fusion mod (guard registration detail)", () => {
	test("the Bash guard is registered alongside the other hooks", () => {
		const { recorded } = recordedSetup();
		const guarded = recorded.events.filter((entry) => entry.event === "tool.call").map((entry) => (entry.matcher as { tool: string }).tool);
		expect(guarded.sort()).toEqual(["Agent", "Bash", "Edit", "NotebookEdit", "Write"]);
	});
});
