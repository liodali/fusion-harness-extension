import { expect, test } from "bun:test";
import { FusionController } from "../src/core/controller.ts";
import { parseScoutModelSetting, scoutModelFor } from "../src/core/scout.ts";

const fresh = () => new FusionController({ runActive: false, phase: "idle", settleNudges: 0, delegating: false, executed: false, revisions: 0, finalFixUsed: false, resumePending: false, scoutCalls: 0 });

test("only an escalation from the executor's model counts", () => {
	expect(scoutModelFor("executor", undefined)).toEqual({ model: "executor", escalated: false });
	expect(scoutModelFor("executor", "supervisor")).toEqual({ model: "supervisor", escalated: true });
	expect(scoutModelFor("supervisor", "supervisor")).toEqual({ model: "supervisor", escalated: false });
	expect(parseScoutModelSetting("opus")).toBeUndefined();
});

test("one escalated scout call per run, inside the scout call limit", () => {
	const subject = fresh();
	subject.start("task");
	expect(subject.beginScout({ escalated: true })).toBeUndefined();
	expect(subject.beginScout({ escalated: true })).toContain("Supervisor scout limit");
	expect(subject.state.scoutCalls).toBe(1);
	expect(subject.beginScout()).toBeUndefined();
	subject.start("next task");
	expect(subject.beginScout({ escalated: true })).toBeUndefined();
});
