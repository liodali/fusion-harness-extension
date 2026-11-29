import type { ConversationView, LiveState, ToolSlot } from "@earendil-works/pi-durable";
import type { ExecutorEvent } from "../../core/worker.ts";

/** One streamed block of the live partial assistant message, as committed to `pi.live`. */
interface PartialBlock {
	type?: unknown;
	text?: unknown;
	thinking?: unknown;
	id?: unknown;
	name?: unknown;
	arguments?: unknown;
}

/** A tool-call block of the partial message keyed by its call ID. */
interface PartialToolCall {
	callId: string;
	name: string;
	args: unknown;
}

const LIVE_DOC_KIND = "pi.live";

function partialToolCalls(live: LiveState | undefined): Map<string, PartialToolCall> {
	const calls = new Map<string, PartialToolCall>();
	const message = live?.generation?.message as { content?: unknown } | undefined;
	const content = message && Array.isArray(message.content) ? (message.content as PartialBlock[]) : [];
	for (const block of content) {
		if (block?.type !== "toolCall") continue;
		const callId = typeof block.id === "string" ? block.id : undefined;
		if (!callId || calls.has(callId)) continue;
		calls.set(callId, { callId, name: typeof block.name === "string" ? block.name : "", args: block.arguments });
	}
	return calls;
}

type TranscriptEntry = ConversationView["entries"][number];

/** The committed text of one assistant entry, concatenated exactly as the
 * live partial accumulates it. The SDK clears the live partial when it
 * commits the entry, so the committed copy is the only evidence a watch may
 * have of the message's text. */
function committedAssistantText(entry: TranscriptEntry): string {
	const message = entry?.model?.[0] as { content?: unknown } | undefined;
	const content = message && Array.isArray(message.content) ? (message.content as PartialBlock[]) : [];
	let text = "";
	for (const block of content) {
		if (block?.type === "text" && typeof block.text === "string") text += block.text;
	}
	return text;
}

/** The committed thinking of one assistant entry, same accumulation as the
 * live partial — the thinking baseline resets against it at the message
 * boundary. */
function committedAssistantThinking(entry: TranscriptEntry): string {
	const message = entry?.model?.[0] as { content?: unknown } | undefined;
	const content = message && Array.isArray(message.content) ? (message.content as PartialBlock[]) : [];
	let thinking = "";
	for (const block of content) {
		if (block?.type === "thinking" && typeof block.thinking === "string") thinking += block.thinking;
	}
	return thinking;
}

/** The committed tool calls of one assistant entry, keyed by call ID. Same
 * shape as the live partial's blocks, but authoritative: a watch that never
 * observed the streaming partial (the SDK clears it on commit, and a watch
 * can combine revisions) still gets names and arguments from here. */
function committedToolCalls(entry: TranscriptEntry): Map<string, PartialToolCall> {
	const calls = new Map<string, PartialToolCall>();
	const message = entry?.model?.[0] as { content?: unknown } | undefined;
	const content = message && Array.isArray(message.content) ? (message.content as PartialBlock[]) : [];
	for (const block of content) {
		if (block?.type !== "toolCall") continue;
		const callId = typeof block.id === "string" ? block.id : undefined;
		if (!callId || calls.has(callId)) continue;
		calls.set(callId, { callId, name: typeof block.name === "string" ? block.name : "", args: block.arguments });
	}
	return calls;
}

/** Map successive structural views of one durable conversation (the `pi.live`
 * document and the transcript window) onto executor progress events, the same
 * vocabulary the Pi session backend emits. Views are immutable revisions: the
 * mapper diffs each one against the last — a committed tool-result entry ends
 * its call with the recorded outcome, a committed assistant entry closes its
 * text and ends the message, new thinking/text grows deltas, a new tool slot
 * starts a call, and changed slot output updates it. Committed endings are
 * emitted in transcript order BEFORE newer live activity: the Pi UI appends
 * progress history and clears the live output on them, so a late text_end or
 * message_end would wipe tool output that newer events just started
 * (reproduced: tool_start → tool_update → text_end). Message boundaries reset
 * the streamed text/thinking baselines, so a combined revision that carries
 * both the commit and the next message's partial never mixes consecutive
 * messages' text into one stream. */
export function createDurableEventMapper(): (view: ConversationView) => ExecutorEvent[] {
	let thinking = "";
	let text = "";
	let toolCalls = new Map<string, PartialToolCall>();
	let slots = new Map<string, ToolSlot>();
	const settled = new Set<string>();
	const started = new Set<string>();
	let seenEntries = new Set<number>();
	let seeded = false;
	return (view) => {
		const events: ExecutorEvent[] = [];
		const wasSeeded = seeded;
		const live = view.docs?.[LIVE_DOC_KIND] as LiveState | undefined;
		// 1) The live partial's current text and thinking — computed before any
		// emission, because the committed endings below need them to decide
		// whether the partial has already moved past the committed message.
		const message = live?.generation?.message as { content?: unknown } | undefined;
		const content = message && Array.isArray(message.content) ? (message.content as PartialBlock[]) : [];
		let nextThinking = "";
		let nextText = "";
		for (const block of content) {
			if (block?.type === "thinking" && typeof block.thinking === "string") nextThinking += block.thinking;
			if (block?.type === "text" && typeof block.text === "string") nextText += block.text;
		}
		// 2) Tool calls of committed assistant entries (authoritative names and
		// arguments): the SDK clears the partial when it commits the entry and
		// creates the tool slots, and a watch can combine revisions, so
		// depending on having observed the streaming partial would lose them.
		const nextCalls = partialToolCalls(live);
		const committedCalls = new Map<string, PartialToolCall>();
		for (const entry of view.entries) {
			if (entry?.kind !== "pi.assistant") continue;
			for (const [callId, call] of committedToolCalls(entry)) if (!committedCalls.has(callId)) committedCalls.set(callId, call);
		}
		const resolveCall = (callId: string): PartialToolCall | undefined => nextCalls.get(callId) ?? committedCalls.get(callId) ?? toolCalls.get(callId);
		const nextSlots = new Map<string, ToolSlot>();
		for (const slot of live?.tools ?? []) nextSlots.set(slot.callId, slot);
		// 3) Committed transcript entries, in transcript order: settle tool
		// calls, close committed text, end messages.
		for (const entry of view.entries) {
			if (seenEntries.has(entry.id)) continue;
			seenEntries.add(entry.id);
			if (!wasSeeded) continue;
			if (entry.kind === "pi.toolResult") {
				const message = entry.model?.[0] as { toolCallId?: string; toolName?: string; isError?: boolean; content?: unknown } | undefined;
				const callId = typeof message?.toolCallId === "string" ? message.toolCallId : undefined;
				if (callId === undefined || settled.has(callId)) continue;
				settled.add(callId);
				const call = resolveCall(callId);
				// A call that ran entirely between two views was never observed
				// running: emit its abbreviated start first, so progress history
				// keeps the tool description and the touched-file metrics, then
				// its outcome.
				if (!started.has(callId)) {
					started.add(callId);
					events.push({ type: "tool_start", toolCallId: callId, toolName: call?.name ?? (typeof message?.toolName === "string" ? message.toolName : "tool"), args: call?.args });
				}
				events.push({
					type: "tool_end",
					toolCallId: callId,
					toolName: typeof message?.toolName === "string" ? message.toolName : (call?.name ?? "tool"),
					isError: message?.isError === true,
					result: message === undefined ? undefined : { content: message.content },
				});
			} else if (entry.kind === "pi.assistant") {
				// The Pi UI saves executor text into progress history and clears
				// the live output on text_end. The committed entry is the only
				// reliable evidence of the final text — the SDK clears the live
				// partial on commit, possibly in the same revision the entry
				// first appears, so streaming deltas may never have been
				// observed. Close the committed text exactly once, then end the
				// message. A message with no committed text only ends.
				const committedText = committedAssistantText(entry);
				if (committedText.length > 0) events.push({ type: "text_end", content: committedText });
				events.push({ type: "message_end" });
				// Message boundary: reset the streamed baselines so the next
				// message's partial starts a fresh stream instead of continuing
				// this one (a combined revision can already carry the next
				// message's partial here). Keep a baseline that still equals the
				// committed content — the commit can be observed before the SDK
				// clears the partial, and re-emitting that text would duplicate
				// the text_end above.
				if (nextText !== committedText) text = "";
				if (nextThinking !== committedAssistantThinking(entry)) thinking = "";
			}
		}
		seeded = true;
		// 4) The partial assistant message: thinking and text grow by append.
		if (wasSeeded) {
			if (nextThinking.length > thinking.length) {
				if (thinking.length === 0) events.push({ type: "reasoning_start" });
				events.push({ type: "reasoning_delta", delta: nextThinking.slice(thinking.length) });
			} else if (nextThinking.length < thinking.length && nextThinking.length > 0) {
				// A provider replaced the committed thinking text (block end): restart it.
				events.push({ type: "reasoning_start" });
				events.push({ type: "reasoning_delta", delta: nextThinking });
			}
			if (nextText.length > text.length) {
				if (text.length === 0) events.push({ type: "text_start" });
				events.push({ type: "text_delta", delta: nextText.slice(text.length) });
			} else if (nextText.length < text.length && nextText.length > 0) {
				events.push({ type: "text_start" });
				events.push({ type: "text_delta", delta: nextText });
			}
		}
		thinking = nextThinking;
		text = nextText;
		// 5) Live tool slots of the current round: a new slot starts the call
		// and changed retained output updates it. A settled call receives no
		// further live events — its committed ending already ran above, and a
		// late update or start would resurrect closed state.
		for (const [callId, slot] of nextSlots) {
			const previous = slots.get(callId);
			const call = resolveCall(callId);
			toolCalls.set(callId, call ?? { callId, name: slot.name, args: undefined });
			if (wasSeeded && previous === undefined && slot.status !== "done" && !settled.has(callId)) {
				started.add(callId);
				events.push({ type: "tool_start", toolCallId: callId, toolName: slot.name, args: call?.args });
			}
			if (wasSeeded && !settled.has(callId) && slot.output !== undefined && slot.output !== previous?.output) {
				events.push({
					type: "tool_update",
					toolCallId: callId,
					partialResult: { content: [{ type: "text", text: slot.output }] },
				});
			}
		}
		toolCalls = nextCalls.size > 0 ? nextCalls : toolCalls;
		slots = nextSlots;
		return events.length === 0 ? [{ type: "other" }] : events;
	};
}
