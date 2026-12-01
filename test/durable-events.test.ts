import { describe, expect, test } from "bun:test";
import type { ConversationView, LiveState } from "@earendil-works/pi-durable";
import type { Message } from "@earendil-works/pi-ai";
import { createDurableEventMapper } from "../src/pi/durable/events.ts";
import { lastAssistantOutputFromMessages } from "../src/executor-backend.ts";

type Entry = { id: number; kind: string; model?: unknown[] };

const view = (options: { live?: object; entries?: Entry[] } = {}): ConversationView =>
	({
		conversation: { id: 1 },
		entries: options.entries ?? [],
		docs: options.live ? { "pi.live": options.live } : {},
	}) as unknown as ConversationView;

const live = (content?: unknown[]): object => ({
	generation: content ? { message: { role: "assistant", content } } : undefined,
});

const toolResultEntry = (id: number, message: object): Entry => ({
	id,
	kind: "pi.toolResult",
	model: [message],
});

describe("createDurableEventMapper", () => {
	test("the first view seeds baselines and emits nothing", () => {
		const map = createDurableEventMapper();
		expect(map(view({ live: live([{ type: "thinking", thinking: "hm" }]) }))).toEqual([
			{ type: "other" },
		]);
	});

	test("maps thinking growth to reasoning_start and reasoning_delta", () => {
		const map = createDurableEventMapper();
		map(view());
		expect(map(view({ live: live([{ type: "thinking", thinking: "hm" }]) }))).toEqual([
			{ type: "reasoning_start" },
			{ type: "reasoning_delta", delta: "hm" },
		]);
		expect(map(view({ live: live([{ type: "thinking", thinking: "hmm" }]) }))).toEqual([
			{ type: "reasoning_delta", delta: "m" },
		]);
	});

	test("maps text growth to text_start and text_delta", () => {
		const map = createDurableEventMapper();
		map(view());
		expect(map(view({ live: live([{ type: "text", text: "hi" }]) }))).toEqual([
			{ type: "text_start" },
			{ type: "text_delta", delta: "hi" },
		]);
		expect(map(view({ live: live([{ type: "text", text: "hi there" }]) }))).toEqual([
			{ type: "text_delta", delta: " there" },
		]);
	});

	test("restarts the stream when a provider replaces committed text", () => {
		const map = createDurableEventMapper();
		map(view());
		map(view({ live: live([{ type: "text", text: "long partial" }]) }));
		expect(map(view({ live: live([{ type: "text", text: "final" }]) }))).toEqual([
			{ type: "text_start" },
			{ type: "text_delta", delta: "final" },
		]);
	});

	test("a new tool slot maps to tool_start with the streamed arguments", () => {
		const map = createDurableEventMapper();
		map(view());
		expect(
			map(
				view({
					live: {
						generation: {
							message: {
								role: "assistant",
								content: [{ type: "toolCall", id: "call-1", name: "bash", arguments: { command: "ls" } }],
							},
						},
						tools: [{ callId: "call-1", name: "bash", status: "running" }],
					},
				}),
			),
		).toEqual([
			{ type: "tool_start", toolCallId: "call-1", toolName: "bash", args: { command: "ls" } },
		]);
	});

	test("changed retained slot output maps to tool_update", () => {
		const map = createDurableEventMapper();
		map(view());
		map(
			view({
				live: { tools: [{ callId: "call-1", name: "bash", status: "running", output: "abc" }] },
			}),
		);
		expect(
			map(
				view({
					live: { tools: [{ callId: "call-1", name: "bash", status: "running", output: "abcdef" }] },
				}),
			),
		).toEqual([
			{
				type: "tool_update",
				toolCallId: "call-1",
				partialResult: { content: [{ type: "text", text: "abcdef" }] },
			},
		]);
	});

	test("a committed tool-result entry ends a never-observed call with start then outcome", () => {
		// The call ran entirely between two views: the abbreviated start keeps
		// the tool description and touched-file metrics before the outcome.
		const map = createDurableEventMapper();
		map(view());
		expect(
			map(
				view({
					entries: [
						toolResultEntry(7, {
							role: "toolResult",
							toolCallId: "call-1",
							toolName: "bash",
							isError: true,
							content: [{ type: "text", text: "boom" }],
						}),
					],
				}),
			),
		).toEqual([
			{ type: "tool_start", toolCallId: "call-1", toolName: "bash", args: undefined },
			{
				type: "tool_end",
				toolCallId: "call-1",
				toolName: "bash",
				isError: true,
				result: { content: [{ type: "text", text: "boom" }] },
			},
		]);
	});

	test("committed endings precede newer live activity", () => {
		// One combined revision: the previous message's entry commits while the
		// next message's tool slot appears with retained output. The endings
		// must come first — a late text_end would clear tool output the
		// tool_start/tool_update just produced (reproduced misorder).
		const map = createDurableEventMapper();
		map(view());
		map(view({ live: live([{ type: "text", text: "report" }]) }));
		expect(
			map(
				view({
					entries: [{ id: 21, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "text", text: "report" }] }] }],
					live: { tools: [{ callId: "call-2", name: "edit", status: "running", output: "patching" }] },
				}),
			),
		).toEqual([
			{ type: "text_end", content: "report" },
			{ type: "message_end" },
			{ type: "tool_start", toolCallId: "call-2", toolName: "edit", args: undefined },
			{ type: "tool_update", toolCallId: "call-2", partialResult: { content: [{ type: "text", text: "patching" }] } },
		]);
	});

	test("a message boundary resets the text baseline: consecutive messages never mix", () => {
		// The next message's partial ("hello there") arrives in the same
		// revision the previous message ("hello") commits. The boundary must
		// start a fresh stream, not continue the old one as a delta.
		const map = createDurableEventMapper();
		map(view());
		map(view({ live: live([{ type: "text", text: "hello" }]) }));
		expect(
			map(
				view({
					entries: [{ id: 31, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "text", text: "hello" }] }] }],
					live: live([{ type: "text", text: "hello there" }]),
				}),
			),
		).toEqual([
			{ type: "text_end", content: "hello" },
			{ type: "message_end" },
			{ type: "text_start" },
			{ type: "text_delta", delta: "hello there" },
		]);
	});

	test("a new reply that matches the committed text still emits its own prefix", () => {
		// Combined revision: the committed reply "hello" and the next message's
		// partial, which so far also reads "hello". Content equality is not
		// identity — the SDK clears the partial at commit, so the equal partial
		// is the new message's own prefix. It must emit text_start with its
		// leading text; otherwise the later growth continues the stale baseline
		// and the UI renders a stream missing its beginning.
		const map = createDurableEventMapper();
		map(view());
		map(view({ live: live([{ type: "text", text: "hello" }]) }));
		expect(
			map(
				view({
					entries: [{ id: 41, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "text", text: "hello" }] }] }],
					live: live([{ type: "text", text: "hello" }]),
				}),
			),
		).toEqual([
			{ type: "text_end", content: "hello" },
			{ type: "message_end" },
			{ type: "text_start" },
			{ type: "text_delta", delta: "hello" },
		]);
		// The new message's growth continues its own stream, prefix intact.
		expect(map(view({ live: live([{ type: "text", text: "hello world" }]) }))).toEqual([
			{ type: "text_delta", delta: " world" },
		]);
	});

	test("new thinking that matches the committed thinking still restarts the stream", () => {
		const map = createDurableEventMapper();
		map(view());
		map(view({ live: live([{ type: "thinking", thinking: "hm" }]) }));
		expect(
			map(
				view({
					entries: [{ id: 61, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "thinking", thinking: "hm" }] }] }],
					live: live([{ type: "thinking", thinking: "hm" }]),
				}),
			),
		).toEqual([
			{ type: "message_end" },
			{ type: "reasoning_start" },
			{ type: "reasoning_delta", delta: "hm" },
		]);
		expect(map(view({ live: live([{ type: "thinking", thinking: "hmm" }]) }))).toEqual([
			{ type: "reasoning_delta", delta: "m" },
		]);
	});

	test("a committed assistant entry maps to message_end; entries never repeat", () => {
		const map = createDurableEventMapper();
		map(view());
		const entries: Entry[] = [{ id: 9, kind: "pi.assistant" }];
		expect(map(view({ entries }))).toEqual([{ type: "message_end" }]);
		expect(map(view({ entries }))).toEqual([{ type: "other" }]);
	});

	test("a committed assistant entry closes its committed text exactly once", () => {
		const map = createDurableEventMapper();
		map(view());
		const entries: Entry[] = [{ id: 11, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "text", text: "final answer" }] }] }];
		expect(map(view({ entries }))).toEqual([
			{ type: "text_end", content: "final answer" },
			{ type: "message_end" },
		]);
		expect(map(view({ entries }))).toEqual([{ type: "other" }]);
	});

	test("committed text closes even when the commit cleared the streamed partial", () => {
		// The SDK clears the live partial when it commits the entry: the watch
		// saw the text grow, then one revision carries the cleared partial and
		// the committed entry together. The committed text must still close.
		const map = createDurableEventMapper();
		map(view());
		map(view({ live: live([{ type: "text", text: "partial" }]) }));
		expect(
			map(
				view({
					entries: [{ id: 5, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "text", text: "partial and final" }] }] }],
				}),
			),
		).toEqual([
			{ type: "text_end", content: "partial and final" },
			{ type: "message_end" },
		]);
	});

	test("a tool slot started from a committed entry carries the committed arguments", () => {
		// The commit created the slot and cleared the partial in one revision:
		// no streaming partial was ever observed, yet the arguments exist in
		// the committed assistant entry.
		const map = createDurableEventMapper();
		map(view());
		expect(
			map(
				view({
					entries: [{ id: 3, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "toolCall", id: "call-9", name: "edit", arguments: { path: "notes.md" } }] }] }],
					live: { tools: [{ callId: "call-9", name: "edit", status: "running" }] },
				}),
			),
		).toEqual([
			{ type: "message_end" },
			{ type: "tool_start", toolCallId: "call-9", toolName: "edit", args: { path: "notes.md" } },
		]);
	});

	test("a committed tool result without its own name borrows the committed call's name", () => {
		const map = createDurableEventMapper();
		map(view());
		expect(
			map(
				view({
					entries: [
						{ id: 4, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "toolCall", id: "call-2", name: "edit", arguments: { path: "a.md" } }] }] },
						toolResultEntry(6, { role: "toolResult", toolCallId: "call-2", isError: false, content: [{ type: "text", text: "ok" }] }),
					],
				}),
			),
		).toEqual([
			{ type: "message_end" },
			{ type: "tool_start", toolCallId: "call-2", toolName: "edit", args: { path: "a.md" } },
			{ type: "tool_end", toolCallId: "call-2", toolName: "edit", isError: false, result: { content: [{ type: "text", text: "ok" }] } },
		]);
	});

	test("historical entries in the baseline view never emit events", () => {
		const map = createDurableEventMapper();
		const baseline: Entry[] = [
			toolResultEntry(1, { toolCallId: "old", toolName: "bash", isError: false }),
			{ id: 2, kind: "pi.assistant" },
		];
		expect(map(view({ entries: baseline }))).toEqual([{ type: "other" }]);
		expect(map(view({ entries: baseline }))).toEqual([{ type: "other" }]);
	});
});

describe("lastAssistantOutputFromMessages", () => {
	test("returns text, stopReason, and errorMessage of the last assistant message", () => {
		const messages = [
			{ role: "user", content: "hi" },
			{
				role: "assistant",
				content: [
					{ type: "text", text: "first" },
					{ type: "text", text: "second" },
				],
				stopReason: "error",
				errorMessage: "boom",
			},
			{ role: "user", content: "later" },
		] as unknown as Message[];
		const output = lastAssistantOutputFromMessages(messages);
		expect(output.text).toBe("first\nsecond");
		expect(output.stopReason).toBe("error");
		expect(output.errorMessage).toBe("boom");
	});
});
