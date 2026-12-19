# Pi SDK 1.6.0 / OpenCode plugin SDK alignment (2.3.2 → 2.4.1)

Status: **complete for v0.4.1** (2026-12-12). The installed-package parity
gate passed on the pinned OpenCode **2.4.1** host and on the operator's
installed CLI, and Pi parity passed on 1.6.0; the supported-host
declaration is final: **OpenCode v2.2.3 – v2.2.5 and v2.4.1 – v2.4.2**
(2.3.x stays model-free accepted only). v0.1.6 shipped the P2 settlement
follow-up; v0.1.7 added the interactive `/fusion-models` TUI picker;
v0.1.8 makes the picker role-aware (supervisor included) and auto-opens
it from `/fusion-config`; v0.1.9 makes every foreign-owner refusal
carry the guided recovery (a live stale-owner incident made the old
dead-end refusal costly); v0.2.0 adds the Claude Code sidecar host
(slice 1 of the porting map); v0.2.1 registers the sidecar at Claude
Code's user scope for every surface including the Desktop app's local
Cowork sessions; v0.3.0 ships the Fusion mod — the live band with GUI
configuration — making the repository itself a Claude Code plugin;
v0.4.0 arms the Fusion supervisor mode (a plugin output style) and the
manual-approve guard for risky commands during active runs; v0.4.2 adds
the Claude Code mode switch and per-role models; v0.4.3 adds there the
supervisor's model and effort, role efforts and the red input box; v0.4.4
adds mid-run amendments on all three hosts and the scout model choice (the
OpenCode and Pi live parity gates were not rerun for either). The
historical 2.3 serve-mode failure remains
recorded in plan C6; the full evidence trail is below.

Six items, each with its verification:

## v0.1.5 release gate — 2026-12-03

Status: **not ready to publish as a verified compatibility release**. Package
version remains 0.1.4; no tag or support-range expansion was made.

- Tested source commit: `7775b4e6cf9c6e14f55784eed2fb121239147132`.
- Full suite: **651 pass / 0 fail**, typecheck, Pi registration and the CI
  syntax targets passed. These checks preceded the workflow-fixture repairs
  described below; the repaired fixture's syntax was checked separately.
- Pinned OpenCode **2.4.1**, installed in a temporary directory (the user's
  installed CLI is 2.4.2). Native surfaces, tool visibility, smoke, restart,
  delegate display, stop, background scouts, clean install and dedicated
  package load all passed. Fresh Pi consumers passed on both npm and Bun.
- Exact dedicated artifact: `fusion-opencode-0.1.4.tgz`, SHA256
  `e49d232d1fe6306672d0cac1713167767fab827154fd9e10235638497a355d93`.
  The tarball used the source commit above and was packed into a temporary
  directory; it is a verification artifact, not a new release.
- Pi live parity failed at its first scout with `401 api_key_expired`.
  Evidence: `artifacts/pi-parity-2026-12-03T060250-831Z.json`.
  Renew the existing OpenCode Go key in the Pi credential configuration
  before retrying. No credentials were changed by the acceptance run.
- OpenCode live workflow passed all agent/mode/tool prerequisites, entered
  the real supervisor context, and observed background delegation plus
  usage events, but timed out without the required three completed actions.
  A reconciliation attempt reported no matching completion notification.
  This does not establish a successful supervisor workflow or C6 acceptance.
  Evidence: `artifacts/opencode-workflow-2026-12-03T061917-377Z.json`.
- The run exposed stale fixture assumptions: `/fusion-run` returns a
  presentation string rather than publishing a synthetic start report;
  background submissions must be counted separately from completed actions,
  which may arrive through `fusion_reconcile`. The fixture now observes the
  actual supervisor context, preserves failure evidence, records native
  execution failures promptly, and sets a three-minute / $0.25 observed-cost
  run budget. These fixture repairs have **not** passed a new live run yet;
  observed-cost limits are not a guarantee of total provider billing.

Next at the pause (superseded by the resumed evidence below): restore the Pi credential, rerun the corrected OpenCode workflow and
diagnose any retained reconciliation failure, then run the remaining C6
scout/parity cases and Pi live acceptance. Keep fixture-driven worker evidence
separate from native model-driven supervisor acceptance. Only after the gates
pass should version 0.1.5, release notes, tags and supported-host declarations
be prepared.

### Resumed acceptance — 2026-12-03

- Pi no longer depends on the expired Go key for this acceptance run: the
  operator selected `zai/glm-5.3-flash`. Real-worker parity passed on Pi
  1.6.0 (`artifacts/pi-parity-2026-12-03T152050-498Z.json`), including the
  full three-action protocol, observed-tool abort, same-run recovery and a
  fresh run. The fixture now invokes session shutdown before deleting its
  temporary project.
- Real Durable stop/restart/reconciliation passed with ZAI at supported
  thinking `low`: `artifacts/pi-durable-stop-live-2026-12-03T152138-772Z.json`.
  The fixture previously injected unsupported `off`; it now uses the model's
  live support list. Pending intent cleared, the stopped-work guard survived
  restart, cleanup released ownership, and no delayed write occurred.
- The real Pi RPC host dispatched `/fusion-stop` during a model-driven
  delegation (`openai/gpt-6.2-sol` supervisor, ZAI executor). Stop persistence,
  settlement and no-late-write checks passed:
  `artifacts/pi-stop-command-live-2026-12-03T152327-581Z.json`. This verifies
  native command dispatch, not the interactive TUI's keyboard handling. The
  fixture's diagnostic text decoder was also corrected to inspect text
  content rather than JSON-escaped strings.
- OpenCode 2.4.1 live workflow passed execute → revise → final-fix on the
  same child, exact final file contents and reset:
  `artifacts/opencode-workflow-2026-12-03T152126-001Z.json`.
- Live scout acceptance exposed a runtime deadlock: the completed child's
  exact notification was queued in the busy supervisor's inbox, but Fusion
  only polled the transcript, which could not drain that inbox until the
  scout tool returned. Fusion now accepts the native `session.inbox.enqueued`
  proof for the active owned scout, validating parent, child, request,
  agent, terminal state and envelope. It retains only one process-local proof
  and preserves transcript fallback; there is no replacement submission or
  new reattachment guarantee. Case A then passed promptly, followed by B/C/D:
  `artifacts/opencode-scout-2026-12-03T153140-932Z.json` (B/C/D; A has its own
  preceding artifact).
- **658 tests passed**, typecheck and modified-fixture syntax passed. The
  rebuilt dedicated tarball passed package-load, native stop and background
  scout checks; its SHA256 is
  `e20b85da0b5440d9317324dcd3ab2b879bbbbb408b4bfdae091979050630f660`.
- Installed-package parity is still being verified. Its old idle detector
  ignored tool progress, interrupted a progressing review/final-fix sequence,
  then attempted a replacement run that Fusion correctly refused. The
  fixture now tracks progress and never automatically replaces the run.
  Its accounting assertions require coverage counts and explicitly incomplete
  totals when background proof supplies no usage; missing readings never
  become invented zeroes. The happy-path fixture keeps a three-minute time
  limit; the optional `FUSION_OPENCODE_ACCEPTANCE_COST_LIMIT` deliberately
  exercises fail-closed admission when accounting is incomplete, rather than
  being waived to force the protocol through.

Remaining release gate: finish installed-package parity and final package
checks, then prepare 0.1.5 and record the precise tested host versions. The
version and declared support range remain unchanged while that check is open.

### Paused again — final finding, 2026-12-03

The installed-package parity fixture now reports observation-stream failures
instead of silently waiting for missing terminal events. Its low-thinking run
failed with:

```text
SchemaError(Expected JSON value
  at ["data"]["metadata"]["fusion"]
Expected a string matching template literal parts
  at ["type"])
```

Evidence: `artifacts/opencode-parity-2026-12-03T154724-885Z.json` and its
`observer.streamError`. This is a concrete blocker; the apparent stalls must
not be attributed solely to model latency or an upstream serve-mode hang.
Next investigate Fusion's delegate progress metadata for non-JSON values
(especially optional properties emitted as `undefined`) and validate it
through the real SDK event schema. Add a regression for stream survival,
then rerun installed-package parity before expanding support or preparing
0.1.5. The fixture also corrected the supervisor variant placement to
`model.variant` and successfully validated `glm-5.3-flash#low` before the run.

The runtime queued-scout-proof fix and seven identity regressions are in the
working tree; full suite 658/658 and the passing live evidence above remain
recorded. Fixture and documentation changes are uncommitted. No version bump,
release tag, push, or publication was performed. Work stopped at the operator's
request; no further model tests were started.

### Progress metadata root cause fixed

The rejection was reproduced directly with Pi-independent OpenCode 2.4.1
schemas. `delegateMonitor` kept optional fields such as `wait` and `recovery`
as own properties with value `undefined` after closing a wait or finishing
a delegation. Its shallow snapshot sent those values inside `metadata.fusion`.
The SDK validates the in-memory event as JSON before transport serialization;
`undefined` is not JSON, so the subscriber terminated even though tool hooks
and worker operations continued. The extra template-literal error was a
secondary event-union decoding error, not a requirement for `fusion` to be a
string.

Snapshots now omit unset optional fields and copy the active wait value. A
regression decodes every lifecycle transition with the real
`SessionEvent.Tool.Progress` schema, without a JSON round-trip that would hide
the bug. **659 tests passed**, typecheck and native delegate-display passed.
The rebuilt candidate SHA256 is
`ea6ea97cb49ba515cdacff97d9648b637af06aa7a37bcc1d277580965cc844b8`.
Live parity confirmed the event stream stayed open (`streamEnded: false`,
`streamError: null`); the fixture then needed to accept the expected
background-pending state while awaiting exact reconciliation. The final
recheck completed execute, revise and final-fix with the stream healthy, but
run 1 was marked incomplete after two settlement nudges. Evidence:
`artifacts/opencode-parity-2026-12-03T181903-942Z.json`. Its observer contains
Fusion summary texts, so next inspect their supervising-session ownership,
turn boundaries and the settlement matcher rather than assuming no summary
was generated. Version and support declarations are still unchanged.

Paused at the operator's request. Next session:
1. Fix and regress the remaining supervisor-settlement mismatch in the
   installed-package parity case; preserve bounded nudges and ownership.
2. Rerun both parity runs, including accounting, recovery and persistent-mode
   checks, then the final model-free package checks on the release artifact.
3. Update acceptance records and the precise tested support declaration;
   prepare 0.1.5, complete required CI checks, then tag/publish.

All changes remain uncommitted. No version bump or release was performed.

### Supervisor settlement fixed and the v0.1.5 gates cleared (2026-12-03, evening)

The settlement mismatch was reproduced from the 181903 observer record
without a new model run: the supervisor session contained three valid
`## Fusion summary` texts inside the run window, but every one was followed
by further text parts. A live host drains queued synthetic messages —
command output, completion notifications — **inside the same running turn**;
each drains as a new user message the still-running supervisor answers, so
the turn's FINAL text part was a conversational reply ("Run settled and
complete; no action owed…"), not the summary. Settlement evaluated only that
final part, burned both nudges on turns that each re-delivered a summary and
then answered more probes, and marked the run incomplete.

The matcher now tracks every text part of the turn together with the Fusion
protocol tool executions (`fusion_delegate`, `fusion_reconcile`,
`fusion_scout`, `fusion_stop`, `fusion_reset`) between them, and evaluates
the turn's **concluding summary**: the latest part whose heading opens its
own line — quoted mid-sentence mentions never qualify — that no later
protocol work overtook. Read-only observability calls never reopen a
protocol. `needsContinuation` and the completion check share that rule, so
the Pi side inherits the same line-anchored semantics. Regressions cover a
summary followed by in-turn synthetic replies (settles, no nudge), a summary
overtaken by a later reconciliation (nudges), the quoted-heading rejection,
and the schema-validated lifecycle snapshots; **661 tests pass**, typecheck
clean. The parity fixture's review/audit windows were keyed to delegation
submissions (a backgrounded delegation settles at its reconciliation, but
recovery guidance has the supervisor inspect the workspace first — the
verification reads land between submission and reconciliation; the recorded
181903 timeline evaluates both windows true under the fixed boundaries).

Release artifact (built exactly as CI packs it): `fusion-opencode-0.1.5.tgz`
SHA256 `8e90f4ba0c449fd6b975b6c7474e70d4df8b4d8f2f5feaca7471bb39146be442`,
`fusion-harness-extension-0.1.5.tgz` SHA256
`52b055875244571cafb0698c2a9b2c47d624630eee521834492a8e33cc3e433f`,
`SHA256SUMS` in `dist/`.

Live gates on that exact artifact, `opencode-go/glm-5.3-flash#low`
supervisor and executor:

- **OpenCode 2.4.1 (pinned host, installed-package parity): PASSED** —
  `artifacts/opencode-parity-2026-12-03T184413-261Z.json`. Run 1 settled at
  its first turn end (`runActive: false`, no nudges), executed the full
  scout → execute → revise → final-fix protocol on one child with
  supervisor review and audit reads in both fixed windows, exact `gamma\n`
  content, usage accounting honest (`available: true`, 1 reported / 3 missing
  turns, `complete: false`), cross-session recovery presentation, refused
  reattachment, clean release, persistent mode, run 2 (`delta\n`, review,
  summary, stats honestly unavailable with a reason), mode off and clean.
  This is the standing C6 installed-package gate.
- **Pi parity (`zai/glm-5.3-flash`): PASSED** —
  `artifacts/pi-parity-2026-12-03T184137-920Z.json`. Both directions of the
  new settlement rule validated on real session hooks: a summary-free
  settle produces the continuation nudge (control), a summary-bearing settle
  does not; full three-action protocol, real per-delegation usage,
  observed-tool abort with an honest failure report, same-run recovery, and
  a fresh run after cleanup.
- **OpenCode 2.4.2 (the operator's installed CLI): attempt 1 failed on
  content accuracy, not on the plugin** —
  `artifacts/opencode-parity-2026-12-03T184333-512Z.json`. The protocol,
  settlement, windows, accounting and recovery all behaved correctly, but
  the executor answered the byte-exact "overwrite with exactly those 6
  bytes" brief with an `edit` whose `oldString` omitted the trailing
  newline (`seed` in `seed\n`), leaving a stale second newline at every
  stage (`gamma\n\n`), and both executor and supervisor verification reads
  — which plainly showed `lines 1-2` with a blank second line — accepted
  it. A sampling-level miss at flash tier, recorded as evidence; the leg was
  rerun unchanged and **PASSED** —
  `artifacts/opencode-parity-2026-12-03T184737-398Z.json`: full protocol with
  exact `gamma\n` / `delta\n` content, settlement at the first turn end with
  zero nudges, review and audit in both fixed windows, honest accounting,
  cross-session recovery, persistent mode, and clean release on host 2.4.2
  against the same artifact SHA.
- Model-free battery on the 2.4.2 host against the artifact: native
  surface, tool visibility, smoke (the doctor now reports `host 2.4.2 …
  supported v2.2.3 – v2.2.5, v2.4.1 – v2.4.2`, no version warning),
  restart, package-load, delegate-display, stop-native, scout-background,
  clean install (`clean-install-2026-12-03T184011-862Z.json`) and consumer
  install (`consumer-install-2026-12-03T184026-530Z.json`) all green.

Support declaration widened accordingly: **OpenCode v2.2.3 – v2.2.5 and
v2.4.1 – v2.4.2**. 2.3.x stays outside — model-free accepted only, its
serve-mode parent-completion gap never live-cleared — so the doctor still
warns there with the re-pin requirement. README, install guide and doctor
tests updated to 0.1.5.

## 1. OpenCode plugin SDK (2.3.2 → 2.4.1)

- The dev pin moved `@opencode/plugin` 2.3.0 → 2.3.2 → **2.4.1** (matching
  the local binary at the time of the November 25 alignment). The 2.3.2
  declaration diff is two files, both non-consumed (`generate` loses
  `video`; `SessionIdleBackground` gains a `codemode` kind); the 2.4.1 diff
  on every surface Fusion consumes is additive (automation domain, TUI
  `job.list`, hook `info`/`codemode`). Recorded in
  docs/opencode-contract-matrix.md § "2.3.2 delta" and
  § "2.4.0/2.4.1 delta". (This section's original 2.3.2-only description is
  superseded by the 2.4.1 batch.)
- **2.4 breaking delta absorbed**: the subagent completion notification's
  text envelope moved from `<subagent …>` to
  `<background-result kind="subagent" …>`; the message metadata identity is
  unchanged and `notificationResult` accepts both spellings.
- CI matrix extended to 2.2.5 / 2.3.0 / 2.3.2 / **2.4.1** (env list and
  matrix kept in sync).
- Model-free acceptance on real `opencode v2.3.2` and `opencode v2.4.1`
  hosts: native-surface, tool-visibility, smoke, restart, package-load,
  delegate-display, stop-native, scout-background — all green on both.
- The supported range (`v2.2.3 – v2.2.5`) is unchanged; the doctor's
  2.3.x/2.4.x warning is by design until live acceptance passes.

## 2. Pi SDK 1.6.0 dependency alignment

- devDependencies: every `@earendil-works/pi-*` package at 1.6.0.
- peerDependencies: `^1.6.0` for every Pi SDK peer (typebox `^1.3.27`
  unchanged). The `overrides` block is **deleted**: pi-coding-agent 1.6.0
  and pi-durable 1.6.0 pin their `@earendil-works` dependencies exactly,
  so the 1.0.x drift hazard (unguided resolution landing an incompatible
  pi-codemode/chord copy) no longer needs the capped window or the
  override.
- Verified through `test:consumer-install` from fresh tarball installs:
  unguided bun **and** npm installs both succeed, the import chain
  (extension root → durable backend → pi-coding-agent) evaluates, and
  every pi-codemode copy in each tree is exactly 1.6.0 carrying the
  released symbol (`toCodemodeIdentifier`; the 1.0.x marker
  `MCP_TYPESCRIPT_PREAMBLE` no longer exists in 1.6.0).
- `test/package-isolation.test.ts` asserts the new shape: no overrides,
  every Pi SDK peer at `^1.6.0`, dev pins satisfying their ranges.

## 3. Pi rendering (render() array mutation)

pi-tui 1.6.0 changed `Component.render` to return `readonly string[]` with
the documented contract "Components may return a cached array: callers must
not modify it" (an unchanged-subtree identity optimization). Fusion's
forwarding (`render: (width) => container.render(width)` in
src/scrollable-select.ts, both call sites) returns the container's array
unchanged; nothing in src mutates a render result; the readonly return type
now also enforces it at compile time. **No change required** — verified by
the clean typecheck against 1.6.0 and the passing suite. The OpenCode TUI
(src/opencode/tui.ts) is a separate solid-js surface and is unaffected.

## 4. Pi validation/lifecycle adaptation

- The Pi event hooks Fusion registers all survive 1.6.0 (`input`,
  `agent_end`, `agent_before_settle`, `agent_settled`, `session_start`,
  `session_shutdown`, `ui_prompt_start`, `ui_prompt_end`); `agent_end`'s new
  `aborted` field is additive. `test:pi-load` passes the full registration
  surface on 1.6.0.
- The real port was the Pi **Durable** layer: pi-durable 1.6.0 removed the
  `watchEvents`/`AgentEvent` surface and reshaped tools/docs:
  - `settle()` now watches the conversation's structural view
    (`conversation.watch()` — entries window plus the built-in `pi.live`
    document) instead of the old agent-event stream.
  - `events.ts` was rewritten as a view-diffing mapper: the first view
    seeds baselines (nothing emitted — historical entries never emit), then
    thinking/text growth becomes reasoning/text deltas, new tool slots
    become `tool_start` (arguments resolve from the partial message's
    streamed tool-call blocks, then from committed assistant entries, then
    from the remembered partials — the SDK clears the partial when it
    commits the entry and creates the tool slots, and a watch can combine
    revisions, so arguments must not depend on having observed streaming),
    changed retained slot output becomes `tool_update`, committed
    `pi.toolResult` entries become `tool_end` exactly once, and a committed
    `pi.assistant` entry closes its committed text exactly once (`text_end`,
    including when no streaming delta was ever observed — the Pi UI saves
    progress history and clears the live output from it) and ends the
    message (`message_end`). Committed endings are emitted in transcript
    order before newer live activity, and message boundaries reset the
    streamed text/thinking baselines unconditionally — content equality is
    not identity: the SDK clears the partial at commit, so a partial that
    matches the committed reply is the next message's own prefix and still
    starts its own stream — so a combined revision never lets a late ending
    wipe newer tool output, mix consecutive messages' text, or swallow a
    new message's leading text.
  - `scout-tools.ts`: `Context` now imports from
    `@earendil-works/chord/context`; `ToolExecutionResult.content` became
    `.output`; the cap wrapper is generic so the wrapped read tool's park
    and details types pass through unchanged; the scout-calls doc gained
    the required `checkpointWhen` policy (every change is a base).
  - `backend.ts`: `BACKGROUND_CONTEXT` stays at `@earendil-works/chord/context`.
- Schema validation: the durable SQLite probe runs the real 1.6.0 SDK
  end-to-end (recorded turn, resume by exact request, unmatched-request
  refusal) and needed a complete `Models` no-op surface — 1.6.0 binds every
  `Models` method at Harness construction (`withClientIdentity`).
- Message delivery: `PromptOptions`/`createAgentSession`/`SessionManager`
  are unchanged for Fusion's usage; the executor session backend needed no
  changes.

## 5. Model configuration (unsupported thinking levels)

pi-ai 1.6.0 exposes each model's available levels through
`getSupportedThinkingLevels`. `reasoning: true` alone does **not** decide
whether `off` is unavailable — the model's thinking-level mapping does: a
reasoning model may still offer `off` (mapped to its lowest effort), while
others (the GPT-6.x family) map none. Both hosts clamp silently
(`AgentSession` `setThinkingLevel` clamps to available levels without a
signal), so Fusion now owns the validation:

- `supportedThinkingLevel(configured, supported)` (src/thinking.ts) clamps
  an unsupported configured level to the closest supported one, preferring
  less thinking on ties; `smallTaskThinkingLevel` runs on that clamp, so an
  unsupported `off` (GPT-6.2) can never be handed to the executor.
- The supervisor application sites (configure, `/fusion`, `/fusion-config`,
  `/fusion-mode`, the mode input transform) go through
  `applySupervisorThinking`, which validates against the live model,
  notifies the operator on a clamp, and keeps the stored state at the level
  actually in effect instead of relying on the host's silent clamp.
- `launchExecutor` and the delegation effective-level computation clamp
  before any session or conversation receives the level.
- `src/pi/worker-runtime.ts` validates configured and per-turn variants
  against the resolved model's supported levels and **fails loudly** on a
  mismatch (the last line of defense before a host's silent clamp).
- OpenCode side: a saved executor model preference is revalidated against
  the live catalog at every fresh run creation (`storedPreferenceValid`;
  no verdict is cached). A transient catalog outcome (an empty list, a
  failed read) answers permissively for that call, so an initially
  unavailable catalog cannot permanently bypass later checks and an
  initially incomplete catalog cannot permanently reject a valid
  preference. A variant the catalog no longer offers — or a removed model —
  refuses run creation with the reconfiguration fix named, instead of being
  silently restored and normalized by the host. Selection was already
  validated (`validateCatalogModel`).
- Regressions: thinking-level clamps (`supportedThinkingLevel`,
  `smallTaskThinkingLevel` with GPT-6.2-shaped support lists), the runtime
  loud refusal, and the OpenCode stale-variant / removed-model /
  unreachable-catalog paths.

## 6. Documentation and diagnostics

- docs/install.md: the 1.0.x-era consumer override section is replaced by
  the verified 1.6.0 configuration (nothing for a consumer to add); the
  Pi-stack validated pins read 1.6.0. The consumer-install row in the
  testing matrix describes the new assertion.
- The `/fusion-doctor` supported-host range stays `v2.2.3 – v2.2.5` and
  README's range stays as-is: both wait on live model-call acceptance
  (the standing C6 gate — the serve-mode hang on OpenCode 2.3 hosts), per
  the release discipline.

## Verification record

- `bunx tsc --noEmit` clean; `bun test` **640 pass / 0 fail** (46 files).
- `bun run test:pi-load` green on 1.6.0 (full registration surface).
- `test:consumer-install`: unguided bun + npm installs healthy, exact
  1.6.0 codemode copies (see `artifacts/consumer-install-*.json`).
- Durable SQLite probe (real 1.6.0 SDK, disposable database) green.
- OpenCode fixtures on the real 2.3.2 host: native-surface,
  tool-visibility, smoke, restart, package-load, delegate-display,
  stop-native, scout-background — all green.
- Live (model-consuming) acceptance not run in this batch: the Pi parity
  fixture is opt-in, and OpenCode serve-mode model calls remain blocked by
  the upstream hang (plan C6). No support-range change.

### P2 review round and v0.1.6 (2026-12-04)

Two P2 findings were raised against the just-published v0.1.5.

1. **Stale summaries could complete changed work.** The settlement counter
   invalidated a summary only for Fusion protocol tools; a review
   reproduction showed a native `write` after the summary, a trailing
   "verification pending", and a turn that settled complete with unaudited
   changes on disk. Invalidating work now covers every tool that is not
   known read-only — the allowlist is native read/grep/glob/ls, web
   fetch/search, skill loading, and Fusion's observability tools; unknown
   tools and shell default to invalidating, because a false invalidation
   costs one bounded nudge while a false complete hides changed work.
   Regressions cover the native-write-after-summary case (nudged) and the
   read-only-after-summary control (settles). Full suite 661 pass / 0 fail.
2. **Support claims vs. recorded evidence.** The review asserted the latest
   recorded 2.4.2 parity run still failed; verified against the artifacts,
   the LATEST 2.4.2 run is the 18:47 rerun
   (`artifacts/opencode-parity-2026-12-03T184737-398Z.json`, `ok: true`,
   exact `gamma\n`, same release tarball SHA) — the `gamma\n\n` failure is
   the earlier 18:43 attempt
   (`artifacts/opencode-parity-2026-12-03T184333-512Z.json`), retained as
   evidence. The operator reviewed the verification and kept the
   **v2.4.1 – v2.4.2** declaration standing under the repo's
   attempt-supersession precedent.

Because the published v0.1.5 tag and its artifacts carry the stale-summary
hole, the fix ships as **v0.1.6**: version bump, the invalidation fix and
its regressions, and refreshed docs in one release. Artifacts
(`fusion-opencode-0.1.6.tgz` SHA256
`88d2dd03e89e45da6a7c533ba4855d6ab4f4b73bd716e90a13b3f6f0eb3da55e`,
`fusion-harness-extension-0.1.6.tgz` SHA256
`3bea8935560ae1867f7770d0ec8bd70bf6fa860ed8962442002bb60c907215e3`).
Model-free gates on the exact artifact: clean install
(`clean-install-2026-12-04T104017-207Z.json`), consumer install
(`consumer-install-2026-12-04T104032-449Z.json`), dedicated package load —
all green; suite and typecheck green. The Pi surface is unchanged by the
fix, so the Pi parity pass of 2026-12-03 stands. Fresh OpenCode
installed-package parity on both live-accepted hosts against the 0.1.6
artifact: **passed on the pinned 2.4.1 host**
(`artifacts/opencode-parity-2026-12-04T104402-807Z.json`) and **passed on
the installed 2.4.2 CLI** (`artifacts/opencode-parity-2026-12-04T104335-892Z.json`)
— run 1 settled at its first turn end with zero nudges on both hosts, with
exact content, both review/audit windows, honest accounting, cross-session
recovery, persistent mode and clean release.

### v0.1.7: the interactive model picker (2026-12-08)

Operator request: `/fusion-config` on OpenCode showed one model with no
role-aware view and no dialog UX. Fusion now registers a TUI keymap command
— `/fusion-models`, also in the command palette — that opens the host's
native select dialog over the enabled catalog: the title shows BOTH roles
(the supervisor's current session model, which OpenCode's own picker owns —
the public client API has no session-model setter — and the saved
executor/scout preference), options are grouped by provider with the current
selection marked and the disabled entries filtered, a variant model prompts
for its variant, and the pick applies through the `/fusion-config` command
so catalog validation and persistence keep one authoritative path; the
confirmation toast quotes the command's own output. Every consumed surface
(`ctx.keymap.layer`, `ctx.ui.dialog.select`, `ctx.ui.router.current`,
`ctx.client.model.list`, `ctx.data.session.get`,
`ctx.data.session.pending`) is capability-checked at runtime; a host without
them registers nothing and keeps the text contract.

Verification: the pure picker logic is unit-covered (8 tests — option
construction, both pinned output-parses including slash- and dot-containing
model IDs, variant choices, applied text, honest supervisor labels); the
model-free TUI fixture (`bun run test:opencode-model-picker`) mounts the real
TUI module in a live terminal with the REAL keymap, router, and toast and
scripts only the catalog, dialog, session client, and session data store —
on the operator's installed 2.4.4 host it proved the capability probe, the
registration through the real keymap layer, both dialogs' content, the
variant prompt, the applied command (`prov/variant-model medium`), and the
rendered confirmation toast. The fixture branches on the capability probe so
the CI matrix's older hosts assert the degradation (no registration, no
dialog, no crash) rather than the full flow. The run/settlement paths are
untouched by this release — the only server-side change is one
`/fusion-config` hint line — so the live parity evidence of 2026-12-03/04
stands for v0.1.7's run behavior. Full suite 669 pass / 0 fail, typecheck
clean, delegate-display regression green, CI runs the new fixture in the
native battery on every pinned host.

### v0.1.8: role-aware configuration UX (2026-12-09)

Operator feedback on v0.1.7's picker: `/fusion-config` answering with a
text wall is the wrong default, and the supervisor looked unconfigurable.
Both addressed, plus one correction: the host DOES expose a session model
switch (`client.session.switchModel` / `ctx.session.switchModel`), so the
v0.1.7 "display-only supervisor" statement was a missed surface. The
picker is now role-aware — Supervisor (switched through the host's
session model switch; `/fusion-config supervisor <provider>/<model>
[variant]` is the text equivalent) and Executor & scout (applied through
`/fusion-config`) — and `/fusion-config` with no arguments auto-opens the
picker in the TUI while keeping its published status text as the
serve/API contract. The status text now shows both roles (`Supervisor: …`
and `Saved executor preference: …`), and its inbox parse accepts both the
old and new preference spellings, since sessions upgraded mid-flight
carry old outputs in their inboxes.

One host behavior was discovered live and is recorded in the contract
matrix: the host re-invokes the slot's render on store changes, which
disposes and re-creates render-scope Solid effects — a render-mounted
watcher re-baselines past the very output that should trigger. The
auto-open watcher therefore lives at plugin-setup scope (proven reactive
there by a probe effect), observing every session's config outputs with a
per-session baseline and opening only for the session this window views.
The fixture also drives its scripted sequence detached: a driver setup
that blocks its own return keeps the session view — and the slot render —
from ever mounting.

Artifacts: `fusion-opencode-0.1.8.tgz` SHA256
`042a2ddb8dfd9c9c0c53abbd5337b706a376ef484d7782ed2b5bb8ce0f9165ba`,
`fusion-harness-extension-0.1.8.tgz` SHA256
`552104dd631ea1627b752f8446f820b5acc8a26b128e5286cf669d43d6593ab4`.
Verification: the TUI fixture drives the full six-dialog sequence on the
installed 2.4.4 host and against the packed tarball (keymap dispatch →
role → model → variant → apply → toast, then a fresh status output
auto-opens → role → model → variant → switchModel → toast), with the
supervisor dialog's current marker from the session's model reference;
the supervisor subcommand, the role-aware status text, and the pure
role/payload/detector logic are unit-covered. Full suite 673 pass /
0 fail, typecheck clean, smoke/delegate-display/package-load/
clean-install/consumer-install green on the artifact. The run/settlement
paths are untouched, so the standing live parity evidence applies.

### v0.1.9: actionable stale-owner refusals (2026-12-09)

A live incident (a Nov-3 run in the operator's `s3_client_dart` workspace
whose owning session died) exposed a UX dead end: every new window
resurrected the retained lease at plugin setup, `fusion_start` refused
with "finish and reset that run first" — unreachable, since
`fusion_reset` refuses foreign owners and the owning session was closed —
and the operator resolve CLI was blocked by the resurrected daemon's
coordinator gate. After the operator confirmed no Fusion work was running
and the daemon was restarted, the resolve CLI settled the record and the
workspace started clean; the diagnosis evidence (owner row, held gate FD,
hot journal, coordinator refusal) is recorded in the contract matrix.

Fix: every foreign-owner refusal now carries the guided recovery — owning
run and session IDs, the retained pending action, the two resolutions
(reopen the owning session, or the exact POSIX-quoted resolve command),
and the pointer to /fusion-status and /fusion-doctor. The registry's own
refusals carry the record identity; the coordination refusal names the
resurrected-daemon case; the shared recovery line says to reopen the
owning session first if it is closed; Pi's claim refusal carries the same
guided recovery. Two unit tests reproduce the incident exactly (seeded
dead-session record reattached at setup; seeded cross-harness record
blocking the claim).

Artifacts: `fusion-opencode-0.1.9.tgz` SHA256
`3281f10eb6e9afcfa7b532e82f4fcb1b65f93e181b573a639b5fb2e3c8efea78`,
`fusion-harness-extension-0.1.9.tgz` SHA256
`921d37a7d8519800b9d1471ba2cb5dc4b09f6b35d0383f482152e0f1064a0793`.
Verification: full suite 675 pass / 0 fail, typecheck clean, smoke /
delegate-display / model-picker / package-load green on the artifact (the
installed host auto-updated to 2.5.0; all model-free fixtures pass on it
and the supported-range warning remains by design). The run/settlement
paths are untouched, so the standing live parity evidence applies.

### v0.2.0: the Claude Code sidecar host, slice 1 (2026-12-09)

The porting map's first target, built to its documented shape A: the
supervisor is the Claude Code session; the executor and scout are Claude
Code agent-definition files generated from the shared system prompts (the
scout's read-only role is a hard tool allowlist); the protocol state,
ownership registry, and guided recovery live in a sidecar MCP server
(`src/mcp/protocol.ts` is a minimal in-repo stdio JSON-RPC implementation —
zero new dependencies; `src/claudecode/service.ts` drives the shared
FusionController with the Pi-style protocol sequence). The whole surface
is workspace-local files Claude Code discovers natively, written by
`bun src/claudecode/install.ts <workspace> [model]`: the project
`.mcp.json` server entry (other servers preserved), the agent files, and
seven slash commands — no plugin packaging needed for v1.

Unit-pinned (17 new tests): the full start -> delegate -> reconcile ->
reset loop over a real git workspace with the executor report parsed and
its claimed files verified against the actual diff; the foreign-owner
refusal both pre-seeded and discovered at claim time, carrying the
v0.1.9 guided recovery verbatim with Claude host tool names; restart
reattachment reissuing the SAME delegation identity through
fusion_resume; stop settling as cancelled; configure validating the
Anthropic tiers (haiku/sonnet/opus/full claude-* IDs, OpenAI names
refused) and writing the agent files; the doctor reporting the shape-A
backend and honest capabilities; the MCP protocol surface (initialize
negotiation, tools/list, tools/call with isError semantics so refusals
reach the model, notifications, unknown-method errors); and the
workspace installer preserving existing .mcp.json servers.

Artifacts: `fusion-opencode-0.2.0.tgz` SHA256
`a67e996c03f87ab700b892425800926d6f2adc2e60f0292b69ac96bb15b145c5`,
`fusion-harness-extension-0.2.0.tgz` SHA256
`3b6aae832cf517aac1e1002bb28e861c1629fda351c822dc6ae3cc94bf3ab1d4`.
Full suite 692 pass / 0 fail, typecheck clean; smoke, delegate-display,
model-picker, and package-load green on the artifact. Open and honest:
the live acceptance round on a real Claude Code host (the same gate
OpenCode releases ship through), hook-based subagent observation, and
usage observation remain open; the Codex port reuses this sidecar layer
directly.

### Infra: CI dependency resolution is now frozen (2026-12-09)

The v0.2.0 PR exposed a latent CI weakness: bun.lock was never
committed (.gitignore's *.lock), so every CI run re-resolved the full
dependency world (1496 packages against the lockfile's 407) and passed
only while the npm registry stayed internally consistent. On 2026-12-09
an @aws-sdk family published versions declaring ranges
(@aws-sdk/nested-clients ^3.998.7 and friends) with no matching
registry versions, and every fresh resolution started failing - the
repo's own lockfile remained healthy throughout (frozen install: 420
installs across 407 packages, no changes). Fix: bun.lock is committed
(.gitignore keeps *.lock but carves out !bun.lock, the same
tracked-exception style the docs use) and both CI install steps run
`bun install --frozen-lockfile`, so resolution is deterministic and a
lockfile/registry mismatch fails loudly at the install step instead of
re-resolving silently. This is the same pinning discipline the host
ranges and model cohorts already follow, applied to the build's own
dependency tree.

### v0.3.0: the Fusion mod - GUI configuration on Claude Code (2026-12-12)

Claude Code Mods (v2.1.287+, drawing in the terminal and the Desktop
app's Code tab) are the surface for the operator's ask: fusion as a mode
with GUI configuration. The repository is now itself a Claude Code
plugin: .claude-plugin/plugin.json (manifest + the sidecar as the fusion
MCP server via ${CLAUDE_PLUGIN_ROOT}), hooks/register.js (the mod), the
generated default agents, and a marketplace manifest. The mod draws the
Fusion band above the prompt - live run summary from the sidecar's new
workspace snapshot (.claude/fusion-status.json, a cache of the manifest,
removed on reset), a Start task input, a free Status toast, a
haiku/sonnet/opus Model picker, and Reset - and owns the seven fusion
commands, registered with literal names so the pre-install review lists
them. One discipline: buttons and commands submit only the same
instructions a typed command would; the supervisor session stays the
protocol's only driver.

Verification: claude plugin validate passes with the full trust listing
(events handled, calls made, the seven command names spelled, the MCP
server, both agents); ten unit tests pin the mod's registrations,
taken-name tolerance, the free display-only status path, the instruction
turns, the band tree with all four buttons, the model picker's
asUser submit, and the task input's submit; the snapshot has service
tests (written at start, removed at reset); the committed agent files
are pinned against the generators; hooks/register.d.ts declares the
mod's contract for the TypeScript suite. Full suite 706 pass / 0 fail,
smoke and package-load green on the packed artifact. Open: the live
round on the operator's Claude Code and Desktop hosts - the plugin
install, the band's look, and a real delegated run.

### v0.4.0: the Fusion mode and the manual-approve guard (2026-12-12)

The OpenCode /fusion experience, ported: a selectable MODE that arms the
supervisor protocol, and a manual-approve gate for the risky commands of
an active run.

- **The Fusion mode** ships as a plugin output style
  (`output-styles/fusion.md`, appearing in /output-style as
  `fusion-claudecode:fusion` — verified in claude plugin validate's
  listing). Selecting it makes the session the Fusion supervisor: runs
  own the workspace, implementation goes through fusion_delegate to
  the fusion-executor subagent, every delegation settles through
  fusion_reconcile, unsettled work follows the guided recovery, and
  models are Fusion's to manage through /fusion-config (auto model).
  The mode draws nothing new — it changes behavior, and the docs say
  plain conversation stays outside the protocol.
- **The manual-approve guard** is the mod's new tool.call hook on Bash:
  while a Fusion run is active, a destructive command (rm -rf, hard
  resets, force pushes, git clean -[fxd], chmod -R, sudo) is held with
  $.ui.ask and proceeds only on an explicit "Run it" — the safe
  default refuses, so a dismissed question, an unanswered one, or a
  headless claude -p run never lets the command through. Outside an
  active run the guard stays out of the way: Claude Code's own
  permission flow decides. This is the run's approve surface, not a
  second global gate.

Verification: claude plugin validate passes with the guard hook and the
output style in the listing; four new unit tests pin the guard (refuse
default, explicit approval proceeds, dismissed/unanswered refuse, no
asking outside runs or for safe commands) and the risky-pattern table;
the mode file is pinned by content. Suite 710 pass / 0 fail, package-
load green on the packed artifact. Open: the live round on the
operator's Claude Code and Desktop hosts, which now covers the mode
selection (/output-style fusion-claudecode:fusion) and a risky command
during a run.

### v0.4.1: the validate findings fixed (2026-12-12)

Four findings from the operator's plugin validation round, each verified
in the code before anything was changed:

- **The doctor warned on a fresh plugin install.** `agentFacts` looked
  only at the workspace's `.claude/agents`, so an empty workspace
  reported `fusion-executor` and `fusion-scout` as not visible — with
  advice the renderer never even showed (differences were dropped for
  unavailable agents). Claude Code exports `CLAUDE_PLUGIN_ROOT` to the
  plugin's stdio MCP servers (verified against the plugin manifest
  reference), so when it is set the doctor now counts the plugin's own
  agents directory as the contribution, names every source it sees
  when workspace files also exist, and the unavailable branch keeps its
  honest warning with context-appropriate recovery advice — now
  rendered. The scout gained its own models fact: the plugin ships the
  executor on sonnet and the scout on haiku (read from the plugin's
  agent files, not assumed), and a `/fusion-config` choice is reported
  as workspace files carrying the selection.
- **The README's scout claim was false on Claude Code.** "The scout
  uses the executor model" holds on Pi and OpenCode and after a
  `/fusion-config` choice on Claude Code; the plugin's shipped defaults
  are executor sonnet, scout haiku (already pinned by the no-drift
  agent test). The README bullet, the quick start, and docs/install.md
  now state the shipped defaults.
- **The plugin directory would refuse a submission.** `LICENSE` (MIT)
  now exists at the plugin root and `plugin.json` declares
  `"license": "MIT"`; a unit test pins the manifest license, its match
  with package.json, and the version lock-step.
- **The installed plugin was behind** (0.3.0 vs 0.4.0): updated through
  `claude plugin update fusion-claudecode@fusion` after this release
  was tagged.

Remaining validate notes, handled honestly: the directory profile's
ICON_MISSING (the submission listing wants an icon; local use and
validation pass without it — offered to the operator, not generated
unasked) and the `.DS_Store` findings (untracked, already gitignored;
the validator itself notes only committed files submit).

Verification: the plugin-aware doctor is pinned in both directions
(plugin context — agents available with named sources, shipped models
reported; workspace context — the honest warning with its advice now
rendered), the renderer changes are pinned in the doctor core suite,
and a live stdio smoke booted the sidecar with `CLAUDE_PLUGIN_ROOT`
set and read the doctor over the wire: 0.4.1,
`fusion-claudecode:fusion-executor`/`-scout`, the sonnet and haiku
shipped defaults, and no fresh-install warning. `claude plugin
validate` passes. Suite 712 pass / 0 fail, package-load green on the
packed artifact.

### v0.4.2: the Claude Code Fusion mode and per-role models (2026-12-12)

`/fusion on|off|takeover` arms the mode per workspace: normal prompts carry
the supervisor instructions and the main session's file edits inside the
workspace are refused (a guardrail, not a sandbox: `Bash` still writes).
The executor and scout are configured separately in
`.claude/fusion-config.json`, and the mod applies the choice to the agent
launch. Commands that only printed their instruction now submit it.
Verified by the unit suite, `claude plugin validate`, and one headless
session in a scratch repository (edit refused; a plain request delegated,
supervisor on haiku, executor on sonnet). The band was not exercised in a
terminal. Known: claimed files reported as absolute paths do not match the
diff evidence.

### v0.4.3: the supervisor's model, role efforts and the red input box (2026-12-12)

In Claude Code, every role has a model and an effort: the supervisor `opus`
at `low` while the mode is on, the executor `sonnet` at `xhigh`, the scout
`haiku`. While the mode is on, `fusion on` shows beside the permission mode
and the active custom theme's input border is turned red, then restored.
Verified by the unit suite, `claude plugin validate`, a headless session
(the main loop ran on Opus) and a terminal session (border red, then
restored byte for byte). Not exercised live: the efforts, the band's new
buttons, and the Desktop app.

### v0.4.4: mid-run amendments and the scout's model (2026-12-15)

A message sent while a run is in progress amends that run instead of
starting a new task, on all three hosts: Pi through its input hook,
OpenCode through the session prompt hook, Claude Code through the new
`fusion_amend` tool; the revision that applies it does not count toward the
limit. The scout runs the executor's model by default and may run the
supervisor's once per run. In Claude Code the supervisor now follows
`/model` unless a tier is chosen, and the Desktop band folds to one
Fusion on/off button. Verified by the unit suite and the Pi load check.
Not exercised live: the amendments on any host, the OpenCode supervisor
scout, and the folded band in the Desktop app.

### v0.4.5: the band on two lines (2026-12-15)

The Claude Code band keeps the status and buttons on its first line and the
role models on a second, so the status no longer wraps in the Desktop app.
The Models menu is two lines as well and no longer offers haiku
(`/fusion-config` still accepts it). Verified by the unit suite. Not
exercised live in the Desktop app.

### v0.4.6: OpenCode 2.6.4 supported (2026-12-19)

OpenCode 2.6.4 joins the declared supported range. Live with a real model
(`zai-coding-plan/glm-5.3-flash`, serve mode): a delegate execute, a revise
and a reset ran through one executor child, `fixture.txt` ended as `beta`,
and usage was reported. The model-free host checks pass on 2.6.4 as well.
The opt-in live probe now turns persistent mode on first (the delegation
tools are hidden otherwise), carries a database-only login into its sandbox
and judges the completed calls by their input action. Not exercised live:
Pi, Claude Code, and the amendments and scout choice on any host.
