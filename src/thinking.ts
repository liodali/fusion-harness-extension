import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";

const THINKING_LEVEL_ORDER: readonly ThinkingLevel[] = [
	"max",
	"xhigh",
	"high",
	"medium",
	"low",
	"minimal",
	"off",
];

function thinkingLevelRank(level: ModelThinkingLevel): number {
	const index = THINKING_LEVEL_ORDER.indexOf(level);
	return index === -1 ? THINKING_LEVEL_ORDER.length : index;
}

/** The supported level closest to `configured`, preferring less thinking on
 * a tie (the small-task direction). Never returns an unsupported level. */
function closestSupportedLevel(
	configured: ThinkingLevel,
	supported: readonly ModelThinkingLevel[],
): ThinkingLevel {
	let best: ThinkingLevel | undefined;
	let bestRank = -1;
	let bestDistance = Number.POSITIVE_INFINITY;
	for (const candidate of supported) {
		const rank = thinkingLevelRank(candidate);
		const distance = Math.abs(rank - thinkingLevelRank(configured));
		if (distance < bestDistance || (distance === bestDistance && best !== undefined && rank > bestRank)) {
			best = candidate;
			bestRank = rank;
			bestDistance = distance;
		}
	}
	return best ?? configured;
}

/** A configured level the model cannot run (GPT-6.2 has no `off`) must not
 * survive: return the closest level the model supports instead. */
export function supportedThinkingLevel(
	configured: ThinkingLevel,
	supported: readonly ModelThinkingLevel[],
): ThinkingLevel {
	if (supported.length === 0) return configured;
	return supported.includes(configured) ? configured : closestSupportedLevel(configured, supported);
}

export function toAgentThinkingLevel(level: ModelThinkingLevel): ThinkingLevel {
	return level;
}

export function orderThinkingLevels(
	levels: readonly ModelThinkingLevel[],
): ThinkingLevel[] {
	return [...levels].sort((a, b) => thinkingLevelRank(a) - thinkingLevelRank(b));
}

export function defaultThinkingLevel(
	levels: readonly ModelThinkingLevel[],
): ThinkingLevel {
	return orderThinkingLevels(levels)[0] ?? "off";
}

export function smallTaskThinkingLevel(
	configured: ThinkingLevel,
	supported: readonly ModelThinkingLevel[],
): ThinkingLevel {
	if (supported.length === 0) return configured;
	// An unsupported configured level (GPT-6.2 has no `off`) clamps to the
	// closest supported one first: the small-task preference then runs on a
	// level the model can actually take.
	const baseline = supported.includes(configured) ? configured : closestSupportedLevel(configured, supported);
	for (const level of ["low", "minimal", "medium", "off"] as const) {
		if (
			supported.includes(level) &&
			thinkingLevelRank(level) >= thinkingLevelRank(baseline)
		) {
			return level;
		}
	}
	return baseline;
}

export function scoutDefaultThinkingLevel(
	levels: readonly ModelThinkingLevel[],
): ThinkingLevel {
	const ordered = orderThinkingLevels(levels);
	if (ordered.includes("low")) return "low";
	for (let i = ordered.length - 1; i >= 0; i--) {
		const level = ordered[i];
		if (level !== "off" && thinkingLevelRank(level) < THINKING_LEVEL_ORDER.length) {
			return level;
		}
	}
	return "off";
}
