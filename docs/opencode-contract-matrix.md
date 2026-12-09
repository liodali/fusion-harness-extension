# OpenCode host contract matrix (2.2.5 ↔ 2.3.0)

Date: 2026-11-16. Scope: the host contracts Fusion's OpenCode adapter depends
on, pinned for the 2.3.0 compatibility plan
(`docs/opencode-2.3-compatibility-plan.md`, slice C1). Each contract names the
official type in `@opencode/plugin` (the supported package) or recorded host
evidence, and states the 2.2.5/2.3.0 difference explicitly. Evidence sources:

- Official declarations: `@opencode/plugin@2.2.5` and `@opencode/plugin@2.3.0`
  (`dist/promise/*.d.ts`), plus `@opencode/schema@2.3.0` for raw shapes.
- Observed host evidence: model-free fixtures on the pinned binaries
  (`opencode v2.2.5`, `opencode v2.3.0`) recorded under `artifacts/`, and the
  probe sessions summarized per row.

The development dependency is pinned to `@opencode/plugin@2.3.0`; the official
server types are identical for every surface Fusion uses, so typechecking
against them covers the 2.2.5 baseline as well.

| # | Contract | Official type / observed evidence | 2.2.5 | 2.3.0 |
| --- | --- | --- | --- | --- |
| 1 | Plugin discovery and export shape | `Plugin.Plugin` (`dist/promise/plugin.d.ts`, identical in both versions): `{ id: string; setup(context): Promise<Cleanup \| void> }`. Discovery resolves the package export — Fusion ships `./server` → `src/opencode/index.ts` and `./tui` → `src/opencode/tui.ts`. Live evidence (2.3.0, `test:opencode-native` phase B/C reproduction): a Git-installed package whose root export throws is skipped when `./server` is present; the probe package loaded `./server`, and Fusion loaded and contributed through both `opencode plugin add` (git source) and a project `plugins` entry. | Server export loaded from package installs and project config. | Unchanged. `/api/plugin` additionally reports `features.tui: true` for plugins that ship a TUI slot (observed 2026-11-16). |
| 2 | Plugin activation timing | No official type. Live evidence (2.3.0): activation is lazy per location — the first API request for a location triggers `setup`, and agent/command contributions land **asynchronously after** the triggering response (artifacts `opencode-native-surface-2026-11-16T085210-207Z.json` failures 1–4 reproduce when fixtures read once; bounded polling shows all contributions arrive). | Same lazy activation; single-shot fixture reads happened to observe settled registries. | Contribution completion lags the first `/api/agent` response by a bounded interval; single-shot reads are not contract-observant. Fixtures must poll for activation (C3 fix; product unchanged). |
| 3 | Registry source/status envelopes (`/api/plugin`) | No official type for the HTTP envelope. Live evidence (2.3.0): installed package plugin → `{ id, source: { type: "package", target: "git+file://…", version: "<git sha>" }, features: { server, tui }, state: { status: "active" } }`; project-config path plugin → `source: { type: "local", path }`; builtins → `source: { type: "builtin" }`. `test:opencode-package-load` on 2.3.0 failed only because its read raced activation (row 2), not because the envelope changed. | Same envelope (`source.type` `package`/`local`/`builtin`, `state.status` `active`). | Unchanged shape. The `features.tui` flag is additive. |
| 4 | Agent editor | Official `AgentEditor` (`dist/promise/agent.d.ts`, identical both versions): `list/get/default/update/remove` — no `add`; `update` on a missing ID creates the agent from an `Agent.Info.default` draft (`mode` starts `primary`, observed). `Agent.Info` from `@opencode/schema/agent`: `system` is the prompt; there is no `prompt` field. | Pinned live on 2.2.5 (fixture phase A passes unchanged). | Unchanged. |
| 5 | Agent registry merge and permission precedence | No official type; host-observed. Merged registry view (via `ctx.agent.list()` and `/api/agent`, identical on **both** hosts): for an agent defined by a Markdown file and updated by the plugin, identical rules are **concatenated** (duplicated), and the host appends default deny rules `{action:"browser",resource:"*",effect:"deny"}` and `{action:"skill",resource:"browser",effect:"deny"}`. Markdown-defined agents stay authoritative over plugin `update`s (phase A). Consequence: the plugin's permission comparison must be semantic (dedupe + ignore pinned host defaults), or equivalent shipped definitions are reported as conflicts (C3 fix; behavior identical on both hosts — the recorded 2.3.0 diagnosis overstated this as a host regression). | Concatenation + the same two host default rules observed live. | Unchanged. |
| 6 | Tool context and progress | Official `ToolContext` (`dist/promise/tool.d.ts`): 2.2.5 = `Omit<Tool.Context, "progress">` + `{ signal: AbortSignal; progress: (update: Tool.Metadata) => Promise<void> }`; 2.3.0 = `Omit<Tool.Context, "progress" \| "cancel">` + the same members, with `signal` now documented as the **cooperative-stop opt-in** ("Reading it … opts the tool into a cooperative stop: on the user's stop the signal aborts and whatever the tool then returns or throws is still reported as the call's result"). Raw `Tool.Context` (`@opencode/schema/tool`): `sessionID`, `agent`, `messageID`, `id`, `progress`, optional `cancel` (Effect). Fusion's `NativeToolContext` mirror (`src/opencode/native-executor.ts`) keeps `sessionID`/`signal`/`progress` and adapters add `agent`; `fusion_scout` and Fusion tools read the signal, so they already opt into cooperative stop on 2.3.0. | `execute.before` hook event: `{ tool, sessionID, agent, messageID, id, input }` (official `ToolHooks`). | Same members; the `signal` documentation changes from plain abort to cooperative stop (behavior Fusion already relies on for stop-during-scout). |
| 7 | Native subagent results (foreground vs backgrounded) | No official type; host-observed. Native `execute` resolves `{ output: { sessionID, status: "completed" \| "running", output } }` (Fusion's `NativeSubagentOutput` mirror). | Foreground calls complete in the foreground (pinned by the M5 live pass on 2.2.3–2.2.5); `status: "running"` occurs only when the host explicitly backgrounds a job. | **Breaking change:** a foreground subagent call is backgrounded — the resolved result carries `status: "running"` and `output: "pending"` (live-captured 2026-11-16, both executor and scout children; the restart fixture's simulation matches). Completion proof arrives later as the notification of row 11. Fusion's executor path already handles this (`backgroundPending` → `fusion_reconcile`); the scout path needed the C4 bounded adoption. |
| 8 | Events and forms | Official `EventDomain.subscribe(options?: SubscribeOptions) → AsyncIterable<SelectedEvent<OpenCodeEvent>>` (`dist/promise/event.d.ts`, identical both versions). Pinned live (2.2.2/2.2.3, re-verified in fixtures): terminal turns arrive as `session.execution.succeeded \| interrupted \| failed` with `data.sessionID`; wait surfaces (`session.permission.updated`, `session.form.*`, usage updates) route by `data.sessionID`. 2.3.0 `session.d.ts` adds hooks/events `fork` and `experimental.model.resolve`, and `SessionRequestMessage` (message `metadata` readable in `session.context` results) — none change Fusion's consumption. | Options-object subscribe, lazy async iterable. | Unchanged for the events Fusion consumes; additive hooks only. |
| 9 | Interruption | Official `SessionDomain` includes `interrupt` (both versions): `ctx.session.interrupt({ sessionID, resume? })`. Fusion surfaces it through the runtime's `abort` (`capabilities.workerAbort` only when present). Live evidence: native scout/executor children report `outcome: "interrupted"` (`test:opencode-stop-native` passes on 2.3.0). | Same. | Unchanged. |
| 10 | Command delivery | Official `CommandDomain`: `CommandEditor.add({ name, description?, execute: (input: CommandInvocation) => Promise<void> })` with `CommandInvocation = { sessionID, prompt: PromptInput.Prompt, delivery: SessionInbox.Delivery }` (identical both versions). Return value is presentation-only; reports are delivered through `ctx.session.synthetic` (2.2.5 renders synthetic `description` in the TUI — kept). The command API (`POST /api/session/:id/command`, 204) is the supported model-free delivery surface. | Same. | Unchanged. |
| 11 | Model catalog entries | Official `ModelDomain` (`dist/promise/model.d.ts`, identical both versions) + live pinning (2.2.3): `ctx.model.list()` resolves `{ location, data: Model[] }` with the flat catalog; Fusion reads `providerID`, `id`/`modelID`, `enabled`, `cost[]`, `variants` (`HostModel` mirror in `src/opencode/index.ts`). `@opencode/schema/model` `Model.Info` is the official shape. | Same. | Unchanged. |
| 12 | Subagent completion notifications | No official type; host-observed and reused as the completion-evidence mechanism. A finished child lands in the **parent** session's `ctx.session.context({ sessionID })` as a synthetic message `{ type: "synthetic", description, metadata: { source: "subagent", childID, agent, state: "completed" \| "error" \| "cancelled" }, text: "<subagent sessionID=\"…\" state=\"…\" description=\"…\">\\n…\\n</subagent>" }`. `agent` is the child's agent (`fusion-executor` — pinned via the restart fixture; `fusion-scout` — live-captured 2026-11-16 on 2.3.0). | Same mechanism (executor reconciliation already depends on it). | Unchanged shape; on 2.3.0 it is the *only* completion proof because foreground calls background (row 7). |

## Contracts with no public type (documented limitation)

Rows 2, 3, 5, 7, 11 (HTTP envelopes and merge behavior) and 12 (notification
shape) have no exported type in `@opencode/plugin`. Fusion keeps narrow
structural mirrors with runtime validation for them:

- `NativeSubagentOutput` and the notification matcher in `src/opencode/`
  (row 7/12) — validated by `test/opencode-native-executor.test.ts`,
  `test/opencode-worker-runtime.test.ts`, and the model-free native fixtures.
- The permission comparison (`src/opencode/agents.ts`) pins the observed host
  default rule set; it is version-dependent parsing kept in `src/opencode/`
  (row 5).
- `/api/plugin` and `/api/agent` consumers stay in the model-free fixtures
  (rows 2/3), never in shared orchestration.

## 2.3.0 behavioral deltas Fusion must absorb (summary)

1. **Foreground subagent calls background** (row 7): every native
   `fusion_delegate`/`fusion_scout` submission may resolve `status: "running"`.
   Executor work already adopts this through `fusion_reconcile`; scout work is
   the C4 slice (bounded wait for the row-12 notification, pending/unknown
   disposition at the deadline, never a resubmission).
2. **Lazy-activation lag** (row 2): fixtures (not the product) must wait for
   contributions before asserting registry state.
3. **Registry rule concatenation** (row 5): the plugin's permission comparison
   must be semantic on both hosts; shipped-equivalent definitions agree, real
   overrides stay visible.
4. **Cooperative stop documentation** (row 6): Fusion tools reading the tool
   signal keep their stop behavior; on 2.3.0 a stopped tool call may return its
   disposition as the call's result instead of being interrupted — the C4
   pending disposition is designed to be returned exactly this way.

No other deltas affect Fusion's contracts. The plugin/TUI declaration files are
byte-identical between `@opencode/plugin` 2.2.5 and 2.3.0 except
`promise/tool.d.ts` (row 6) and `promise/session.d.ts` (row 8, additive).

## 2.3.2 delta (2026-11-22)

The development dependency moved from `@opencode/plugin@2.3.0` to
`@opencode/plugin@2.3.2` (CI matrix extended to 2.2.5 / 2.3.0 / 2.3.2). The
declaration diff between 2.3.0 and 2.3.2 is two files, both non-consumed:

- `promise/plugin.d.ts` (and the Effect twin): `generate` drops the `video`
  job (`Omit<ExperimentalGenerateApi, "video">`, "server-only for now").
  Fusion never calls `generate`.
- `promise/session.d.ts` (and the Effect twin): `SessionIdleBackground` gains
  a `kind: "codemode"` member (`{ sessionID, jobID }`). Fusion never reads
  `SessionIdleBackground`; completion evidence stays the row-12 parent
  notification.

Model-free acceptance on the real `opencode v2.3.2` host
(`FUSION_OPENCODE_BIN` scratch install): native-surface, tool-visibility,
smoke, restart, package-load, delegate-display, stop-native (scout stop
confirmed, tool adopts "cancelled"), and scout-background
(adopted-notification, one child) all green — artifacts under `artifacts/`.
The supported-range declaration in `/fusion-doctor` stays `v2.2.3 – v2.2.5`
until live acceptance passes (plan C6 gate); the smoke doctor therefore still
warns on 2.3.2 by design.

## 2.4.0/2.4.1 delta (2026-11-25)

The development dependency moved from `@opencode/plugin@2.3.2` to
`@opencode/plugin@2.4.1` (matching the local `opencode v2.4.1` binary; no
2.4.2 exists yet — npm latest is 2.4.1). The declaration diff on every surface
Fusion consumes is **additive** except one behavioral break:

1. **Breaking — the completion notification's text envelope was renamed**
   (rows 7/12). The synthetic message's `type`, `description`, and
   `metadata` (`source: "subagent"`, `childID`, `agent`,
   `state: completed|error|cancelled`) are byte-identical, but `text` moved
   from `<subagent sessionID="…" state="…" description="…">…</subagent>` to
   `<background-result kind="subagent" sessionID="…" state="…" description="…">…</background-result>`
   (live-captured 2026-11-25 on v2.4.1, evidence artifact
   `artifacts/opencode-2.4.1-notification-envelope-2026-11-25T011250-50Z.json`;
   reproduced by `test:opencode-scout-background`
   and `test:opencode-stop-native` failing on 2.4.1 before the fix). The old
   matcher silently skipped every 2.4 notification, so backgrounded scout
   waits ran to their full deadline and reported the pending disposition.
   `notificationResult` now accepts both spellings; the metadata identity
   stays the authoritative match.
2. **Plugins load fully in the background again** (row 2 amplified). 2.4.0
   removed the ≤5 s wait the v2.2.7–2.3.x server added for plugin-dependent
   endpoints; right after startup `/api/agent`, `/api/command`, and the
   catalog can answer empty or partial. Fixtures already poll for activation;
   nothing in Fusion reads those registries during `setup`.
3. **TUI peer range relaxed to `@opentui/core|solid >=0.8.0`** (2.4.1,
   #65819). Fusion's `@opentui/solid@0.8.0` pin satisfies it. (2.4.0 exactly
   required OpenTUI 0.9.4 and would have refused this plugin's TUI slot; the
   `registerCodeBlockRenderer` signature break does not affect Fusion, which
   uses `ui.slot` only.)
4. **Additive surfaces, none consumed**: `ctx.experimental.automation.
   {create,list,delete}` (2.4.1), TUI `ctx.job.list(sessionID)` (2.4.0),
   `execute.before/after` hook events gain `info`/`codemode` (2.4.0),
   `SessionIdleBackground` gains `kind: "video"` (2.4.1), plugin tool
   `options.codemode` object form with `pinned` deprecated (2.4.0 — Fusion
   does not set `pinned`), `experimental.job.updated`/`job.cancel` (2.4.0),
   version-following plugin installs auto-update every 24 h (2.4.0 — an
   install-docs behavior note: consumers installing `fusion@latest` or a
   range now receive updates without a manual step).
5. **Model-free acceptance on the real `opencode v2.4.1` host** (2026-11-25):
   smoke, native-surface, tool-visibility, package-load, and restart green;
   scout-background and stop-native green after the envelope fix (re-verified
   green on a pinned v2.3.2 binary, so the dual-envelope matcher is backward
   compatible). The doctor's supported-range declaration **stays
   `v2.2.3 – v2.2.5`**: model-free acceptance does not satisfy the documented
   acceptance gate, which requires live acceptance before the declaration
   widens. The doctor therefore still warns on 2.3.x and 2.4.x hosts by
   design; the CI matrix pins 2.4.1 for model-free verification only.
6. **CI regression surfaced by the 2.4 matrix (2026-11-29)**: PR #3's own run
   failed the `native (2.2.5)` leg the same way (run 44922116571; checks are
   not required, so it merged unnoticed). The 2.2.x pins never background a
   foreground subagent (row 7), so an interrupted scout resolves as a native
   error naming the cancelled child, and the tool's catch reported it as a
   generic failure. Two fixes: the stop's scout scope is written to the stop
   record before interruption attempts (the catch raced the scope
   assignment), and the scout tool's catch adopts that exact-identity error
   as the stop's cancelled disposition (`test:opencode-stop-native` green on
   a real v2.2.5 host; the 2.3.2/2.4.1 legs re-verified unchanged).
7. **2.4.2 (verified 2026-11-29)**: released 2026-11-26; the local binary
   self-updated to it. The declaration diff on Fusion's consumed surfaces is
   empty — only `gui/*` files changed (unconsumed). The release notes are
   additive for Fusion (promise plugin API calls honor `signal`; agents gain
   `instructions`; session moves carry their subagents). Model-free
   native-surface green on the real v2.4.2 host. The 2.4.x plugin registry
   settles after the agent/command contributions — one CI 2.4.1 leg and one
   local 2.4.2 run failed a single-shot `/api/plugin` read and both passed
   on retry — so the fixture now polls the plugin listing bounded, the same
   row-2 discipline as its agent poll.
8. **2.4.x agent-registry convergence (2026-11-29)**: the rows 4/5 semantics
   hold in the steady state on 2.4.x, but the merged registry settles
   asynchronously (SQLite rows plus the Markdown file watcher): reads taken
   right after activation or a config-watch reload transiently showed the
   plugin's update over the Markdown agent, a removed Markdown agent, or a
   mid-replay duplicate (two CI 2.4.1 legs; both fully green on retry). The
   native-surface fixture polls each pinned read to its settled state — the
   row-2 discipline applied to the rows 4/5 assertions.
9. **Required CI (2026-11-30)**: the five verification checks (`package` and
   the four `native (<version>)` matrix jobs) are required on `main` through
   the `require-pr-on-default` ruleset (non-strict: no up-to-date-with-main
   requirement), and the workflow runs on every pull request so the checks
   always exist. A failed or missing check now blocks the merge — the 2.2.5
   stop bug and the 2.4.x registry flakes previously merged past red legs
   precisely because nothing gated on them. Changing the native matrix job
   names requires updating the ruleset's pinned contexts in step.

## Live queued scout completion (2026-12-03, OpenCode 2.4.1)

The model-driven scout case exposed a distinction the model-free fixture did
not exercise: `session.inbox.enqueued` carries the completed child's native
synthetic payload while its supervisor is blocked inside `fusion_scout`.
That payload is not yet in `ctx.session.context`; draining the parent's inbox
requires the active tool to return. Polling only the transcript therefore
waited through the five-minute deadline despite a completed scout child.

Fusion now retains the active owned scout's exact queued notification from
this event. The official SDK event shape is `data.{sessionID,inboxID,item}`
with `item.{type,payload,delivery}` (`@opencode/schema/session-event`). The
same row-12 matcher checks source, child, request description, scout agent,
terminal state and text envelope, with the parent checked against the worker
owner. A bare terminal event, foreign parent/child/request or malformed
payload cannot supply an answer. One process-local proof is retained, cleared
at the request boundary; transcript matching remains the fallback. No new
active-turn reattachment, post-restart delivery or usage guarantee is implied.

Live scout cases A–D passed after the fix, and the rebuilt package passed
native-stop and background-scout fixtures. Regression cases cover queued proof
with an empty transcript and each identity/shape rejection. Full suite:
658 pass / 0 fail. The release acceptance record is maintained in
`docs/pi-1.6-sdk-alignment.md`; support declarations still depend on that gate.

## Supervisor settlement and mid-turn synthetic draining (2026-12-03, OpenCode 2.4.1/2.4.2)

The installed-package parity run exposed a host behavior the model-free
fixtures could not: a live host drains queued synthetic messages — command
output, completion notifications — **inside the same running supervisor
turn**. Each drained message becomes a new user message the still-running
turn answers, so the turn's final `session.text.ended` part is a
conversational reply, not the protocol's `## Fusion summary`, even when a
valid summary part exists earlier in the same turn. Settlement that
evaluated only the final part nudged twice against runs that had already
delivered their summary and then marked them incomplete.

Settlement now tracks every text part of the turn together with the Fusion
protocol tool executions between them (`fusion_delegate`, `fusion_reconcile`,
`fusion_scout`, `fusion_stop`, `fusion_reset`; read-only observability tools
never count) and evaluates the **concluding summary**: the latest part whose
heading opens its own line — a heading merely quoted mid-sentence never
qualifies, on either harness (`isSummaryHeadingLine` in `src/prompts.ts`) —
that no later protocol work overtook. The continuation nudge and the
completion check share that rule. Interrupted, failed and unresolved-work
terminals keep their existing semantics: no nudge, run stays active.

Verified three ways: regressions for the summary-then-synthetic-replies
turn (settles without a nudge), the summary-overtaken-by-reconciliation
turn (nudges), and the quoted-heading rejection; the pinned 2.4.1
installed-package parity settled run 1 at its first turn end with zero
nudges and exact content; Pi parity validated both directions of the rule
on real `agent_before_settled` hooks. Full suite: 661 pass / 0 fail.

P2 review follow-up (same day): the first cut invalidated a summary only for
Fusion protocol tools, and a reproduced stale-summary completion slipped
through — a native `write` after the summary, a trailing "verification
pending", and the turn ended with the run reported complete and unaudited
changes on disk. Invalidation now covers every tool that is not known
read-only: the allowlist is native read/grep/glob/ls, web fetch/search,
skill loading, and Fusion's observability tools (status, stats, resume,
configure); unknown tools and shell default to invalidating, because a
false invalidation costs one bounded nudge while a false complete hides
changed work. Regressions cover the native-write case and the
read-only control that must still settle.

## Model picker TUI surface (2026-12-08, OpenCode 2.4.x)

`/fusion-models` (TUI keymap command, also in the command palette) consumes
host surfaces newer than everything pinned above, each capability-checked
at runtime: `ctx.keymap.layer` with a `KeymapCommand`
(`{id, title, description, palette, slash: {name}, run}`), `ctx.ui.dialog`
(`select` with `{title, options: {value,title,description,category},
current}`, `alert/confirm/prompt` unused), `ctx.ui.router.current()` →
`Route`, `ctx.client.model.list()` → `ModelListOutput.data` (enabled
filtering is Fusion's), `ctx.data.session.get` → `SessionInfo.model` for the
supervisor display, and `ctx.data.session.pending.{list,sync}` to read the
/fusion-config outputs the server command already publishes. A host without
any of these registers nothing — the text contract stays authoritative.

Two honest limits are pinned: the supervisor's model is DISPLAYED only,
because the public client API exposes no session-model setter
(`session.update` covers title/metadata/permissions/archived; OpenCode's
own model picker owns that choice), and the picker applies its selection
through the `/fusion-config` command rather than writing plugin state
directly, so catalog validation and persistence keep one authoritative
path — the confirmation toast quotes the command's own output, including
validation failures.

Verification: `bun run test:opencode-model-picker` mounts the real TUI
module in a live terminal with the REAL keymap, router, and toast (only the
catalog, dialog, session client, and session data store are scripted).
Live on the operator's 2.4.4 host it proves the capability probe, the
registration through the real keymap layer, the dialog content — both
roles' current values in the title, the enabled catalog sorted and grouped,
the saved preference as the current marker, the disabled model filtered —
the variant prompt for a variant model, the applied command text
(`prov/variant-model medium`), and the rendered confirmation toast
(`artifacts/opencode-model-picker-*.json`). The fixture branches on the
capability probe so older matrix legs assert the degradation (no
registration, no dialog, no crash) instead of the full flow. CI runs it in
the native battery on every pinned host.

## Picker follow-up: both roles and the auto-open (2026-12-09)

Operator feedback after v0.1.7: `/fusion-config` answering with a text
wall is the wrong default, and the supervisor looked unconfigurable. Both
fixed, with one correction to the earlier row: the host DOES expose a
session model switch (`ctx.session.switchModel` /
`client.session.switchModel` — `SessionSwitchModel {sessionID, model:
ModelRef}`), so the supervisor is configurable by Fusion after all; the
v0.1.7 "display-only" statement was a missed surface, corrected in the
docs. The picker is now role-aware — Supervisor (session model switch)
and Executor & scout (the /fusion-config command) — and
`/fusion-config supervisor <provider>/<model> [variant]` is the text
equivalent, with the no-argument status text showing both roles
(`Supervisor: …`, `Saved executor preference: …`).

`/fusion-config` with no arguments now opens the picker in the TUI: the
command still publishes its status text (the serve/API contract is
unchanged), and the TUI plugin watches for a NEW status-shaped output and
opens the dialog. One host behavior was discovered live and shapes the
design: the host re-invokes the slot's render on store changes, which
disposes and re-creates render-scope Solid effects — a watcher mounted in
the render re-baselines past the very output that should trigger. The
watcher therefore lives at PLUGIN-SETUP scope (proven reactive there by a
probe effect): it observes every session's config outputs, keeps a
per-session baseline, and opens the dialog only for the session this
window is viewing. A driver setup that blocks its own return would keep
the session view (and the slot render) from ever mounting — the fixture
now drives its scripted sequence detached so plugin loading completes.

Verification: the TUI fixture drives the full six-dialog sequence —
keymap dispatch → role → model → variant → /fusion-config apply → toast,
then a fresh status output auto-opens → role → model → variant →
switchModel → toast — with the supervisor dialog's current marker from
the session's model reference and the switch payload split on the first
slash; the server-side supervisor subcommand and the role-aware status
text are unit-covered (the status text parse accepts both the old and new
`Saved [executor ]preference:` spellings, since sessions upgraded
mid-flight carry old outputs in their inboxes). Full suite 673 pass /
0 fail, typecheck clean.

## Stale-owner refusal: the live incident and the fix (2026-12-09)

A live incident surfaced a UX dead end, not a protocol gap: a Nov-3 run in
`s3_client_dart` whose owning session died kept the workspace, and every
new window resurrected it at plugin load (the setup reattach claims the
retained lease with the record's own token, holding the per-workspace
coordinator for the daemon's lifetime). `fusion_start` from a new session
was refused with "finish and reset that run first" — unreachable advice,
because `fusion_reset` refuses foreign owners by design, and the owning
session was closed. The operator resolve CLI was additionally blocked by
the resurrected daemon's coordinator gate. Diagnosis evidence: the
`owners.sqlite` row (run, owner session, pending execute), the daemon's
held gate FD (lsof), the hot gate journal, and the resolve CLI's
coordinator refusal — after closing the daemon, the CLI resolved the
record and the workspace started clean.

Fix (v0.1.9): every foreign-owner refusal now carries the guided
recovery instead of a dead end — the owning run and session IDs, the
retained pending action, the two resolutions (reopen the owning session
and recover there, or the exact POSIX-quoted resolve command), and the
pointer to /fusion-status and /fusion-doctor. The registry layer's own
refusals carry the record identity (run/owner) and the coordination
refusal names the resurrected-daemon case (close this workspace's
windows and retry). The shared "recover in the owning session" line now
says to reopen or resume the owning session first if it is closed, and
Pi's claim refusal carries the same guided recovery. Two unit tests
reproduce the exact incident: the setup-reattach refusal from a seeded
dead-session record, and the cross-harness claim refusal from a seeded
Pi-owned record.
