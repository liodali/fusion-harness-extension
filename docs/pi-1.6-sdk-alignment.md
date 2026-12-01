# Pi SDK 1.6.0 / OpenCode plugin SDK alignment (2.3.2 → 2.4.1)

Status: model-free acceptance complete (2026-11-22); live model-call
acceptance remains the standing gate (the OpenCode 2.3 serve-mode hang, plan
C6 — the supported-host declaration is unchanged by this batch).

Six items, each with its verification:

## 1. OpenCode plugin SDK (2.3.2 → 2.4.1)

- The dev pin moved `@opencode/plugin` 2.3.0 → 2.3.2 → **2.4.1** (matching
  the local `opencode v2.4.1` binary; no 2.4.2 exists). The 2.3.2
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
