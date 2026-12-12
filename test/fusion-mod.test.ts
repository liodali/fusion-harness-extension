import { beforeAll, describe, expect, test } from "bun:test";
import { bandSummary, INSTRUCTIONS, isRiskyCommand, parseStatusSnapshot, register, resetStatusCache } from "../hooks/register.js";

interface Recorded {
	events: { event: string; matcher: Record<string, unknown> | undefined; handler: (a: unknown, b: unknown, next: (value: unknown) => unknown) => Promise<unknown> }[];
	commands: { name: string; immediate?: boolean }[];
	promptSubmits: { text: string; asUser?: boolean }[];
	toasts: string[];
	reads: string[];
	invalidates: number[];
}

function recordedSetup(statusText?: string) {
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
		fs: { read: async (path: string) => { recorded.reads.push(path); if (statusText === undefined) throw new Error("missing"); return statusText; } },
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
	return { recorded, $, next, sessionStart, commandEntry, commandHandler, render, renderEntry };
}

const snapshot = JSON.stringify({ runId: "run-1234678", phase: "executing", executed: false, revisions: 0, finalFixUsed: false, scoutCalls: 1, model: { provider: "anthropic", modelId: "sonnet" }, pending: { action: "execute", requestId: "Fusion execute req-1" }, updatedAt: "2026-12-12T00:00:00.000Z" });

describe("the Fusion mod", () => {
	test("session.start registers all seven commands with literal names and the right immediate flags", async () => {
		const { recorded, $, next, sessionStart } = recordedSetup();
		await sessionStart.handler($, {}, next);
		expect(recorded.commands.map((command) => command.name).sort()).toEqual(["fusion-clean", "fusion-config", "fusion-doctor", "fusion-resume", "fusion-run", "fusion-status", "fusion-stop"]);
		expect(recorded.commands.filter((command) => command.immediate).map((command) => command.name).sort()).toEqual(["fusion-config", "fusion-status", "fusion-stop"]);
	});

	test("a taken command name never skips the rest of the registrations", async () => {
		const { recorded, $, next, sessionStart } = recordedSetup();
		$.command.register = async (definition: { name: string }) => { if (definition.name === "fusion-run") throw new Error("/fusion-run refused: taken"); recorded.commands.push(definition); };
		await sessionStart.handler($, {}, next);
		expect(recorded.commands).toHaveLength(6);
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

	test("fusion-run with a task returns the start instruction; without one it hints instead", async () => {
		const { $, next, commandEntry } = recordedSetup();
		const withTask = (await commandEntry("fusion-run").handler($, { args: "fix the login bug" }, next)) as { text: string };
		expect(withTask.text).toContain("fusion_start");
		expect(withTask.text).toContain("fix the login bug");
		const withoutTask = (await commandEntry("fusion-run").handler($, { args: "" }, next)) as { text: string; isTextDisplayOnly?: boolean };
		expect(withoutTask.isTextDisplayOnly).toBe(true);
		expect(withoutTask.text).toContain("/fusion-run <what to do>");
	});

	test("fusion-config with a model instructs; without one it shows the current model read-only", async () => {
		const { $, next, commandEntry } = recordedSetup(snapshot);
		const withModel = (await commandEntry("fusion-config").handler($, { args: "opus" }, next)) as { text: string };
		expect(withModel.text).toContain("fusion_configure");
		expect(withModel.text).toContain("opus");
		const withoutModel = (await commandEntry("fusion-config").handler($, { args: "" }, next)) as { text: string; isTextDisplayOnly?: boolean };
		expect(withoutModel.isTextDisplayOnly).toBe(true);
		expect(withoutModel.text).toContain("sonnet");
	});

	test("the remaining commands return their instructions verbatim", async () => {
		const { $, next, commandEntry } = recordedSetup();
		expect(((await commandEntry("fusion-doctor").handler($, { args: "" }, next)) as { text: string }).text).toBe(INSTRUCTIONS.doctor);
		expect(((await commandEntry("fusion-resume").handler($, { args: "" }, next)) as { text: string }).text).toBe(INSTRUCTIONS.resume);
		expect(((await commandEntry("fusion-stop").handler($, { args: "wrong brief" }, next)) as { text: string }).text).toContain("wrong brief");
		expect(((await commandEntry("fusion-clean").handler($, { args: "" }, next)) as { text: string }).text).toBe(INSTRUCTIONS.clean);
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

	test("the Model button opens the tier menu and a pick submits the configure instruction as the user", async () => {
		const { recorded, $, next, renderEntry } = recordedSetup(snapshot);
		await renderEntry.handler($, { component: "AbovePrompt" }, next);
		const menu = (await renderEntry.handler($, { component: "AbovePrompt" }, next)) as { children: unknown[] };
		const open = menu.children as { kind: string; key?: string; onPress?: () => unknown }[];
		const modelButton = (JSON.stringify(menu).includes('"key":"fusion-config"') ? (await renderEntry.handler($, { component: "AbovePrompt" }, next) as { children: unknown[] }) : menu) as { children: unknown[] };
		// The band starts closed; the Model button opens the menu on the next render.
		const initial = await renderEntry.handler($, { component: "AbovePrompt" }, next) as { children: { kind: string; key?: string; onPress?: () => unknown }[] };
		const openModel = initial.children.find((child) => child.kind === "Button" && child.key === "fusion-config")!;
		await openModel.onPress!();
		const menuTree = (await renderEntry.handler($, { component: "AbovePrompt" }, next)) as { children: { kind: string; key?: string; onPress?: () => unknown }[] };
		for (const key of ["fusion-haiku", "fusion-sonnet", "fusion-opus"]) expect(JSON.stringify(menuTree)).toContain(`"key":"${key}"`);
		const sonnet = menuTree.children.find((child) => child.kind === "Button" && child.key === "fusion-sonnet")!;
		await sonnet.onPress!();
		expect(recorded.promptSubmits).toHaveLength(1);
		expect(recorded.promptSubmits[0].text).toContain("fusion_configure");
		expect(recorded.promptSubmits[0].text).toContain("sonnet");
		expect(recorded.promptSubmits[0].asUser).toBe(true);
		void open; void modelButton;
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
		const guard = recorded.events.find((entry) => entry.event === "tool.call");
		expect(guard?.matcher).toEqual({ tool: "Bash" });
	});
});
