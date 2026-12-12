# Porting map: Claude Code, Claude Desktop, and Codex (2026-12-09)

Status: **design proposal, not yet committed to a release.** This map answers
one question with current, cited evidence: what does it take to run Fusion's
supervisor/executor/scout protocol on Claude Code (and Desktop) and on
OpenAI's Codex, with each host's native models? Nothing here is
live-verified yet; every "to pin" item is an explicit spike task, the same
way the OpenCode host-contract matrix was built.

## 1. What Fusion actually needs from a host

The architecture is already split for this: `src/core/` (controller,
workflow, guidance, manifest, budget, scout, recovery) and `src/workspace/`
(ownership registry — filesystem SQLite, deliberately host-independent; the
resolve CLI) are shared. A host adapter provides exactly two things:

1. **A supervisor surface** — the ten fusion tools (start/delegate/scout/
   reconcile/reset/configure/resume/stats/status/stop) as callable controls
   with server-side state. On OpenCode this is in-process tool registration;
   on Pi it is the extension command surface.
2. **A `WorkerRuntime`** (`src/core/worker.ts`): `create/open/submit/
   reattach/abort/release/shutdown` plus honest capabilities
   (`transcriptReopen`, `workerAbort`, `readOnlyScout`, `workerEvents`, …).
   Two precedents exist: the OpenCode native-subagent runtime (children
   inside the host) and the Pi durable backend (workers as separate
   processes the controller drives).

Everything else — per-role model selection, event observation, completion
proof — is expressible through those two contracts, and every capability a
host lacks is *reported as lacking*, never assumed.

## 2. The 2026 discovery that changes the design

Both target hosts now have the four mechanisms Fusion needs, which was not
true a year ago:

| Mechanism | Claude Code | Codex CLI |
| --- | --- | --- |
| Subagents | Yes — `.claude/agents/*.md` (or plugin-bundled), frontmatter: `model` (`sonnet`/`opus`/`haiku`/`inherit`/full ID), `tools`/`disallowedTools` allowlists, `permissionMode`, `maxTurns`, `background`, `skills` ([sub-agents docs](https://code.claude.com/docs/en/sub-agents)) | Yes — GA since v0.115.0 (2026-03); custom agents are TOML files in `.codex/agents/` with `name`, `description`, `developer_instructions`, `model`, `model_reasoning_effort`, feature toggles ([subagents docs](https://developers.openai.com/codex/subagents)) |
| Per-role models | Subagent `model` field; main session via `/model` | `[agents]` defaults + per-agent TOML; reasoning effort low→ultra ([models: gpt-6.2-sol, gpt-6-luna]) |
| Hooks / events | `PreToolUse` (can **deny** a tool call with `hookSpecificOutput.permissionDecision`), `PostToolUse`, `SubagentStart`/`SubagentStop` (matcher on the agent name), `SessionStart`, `Stop`, `UserPromptSubmit`, `PreCompact` ([hooks docs](https://code.claude.com/docs/en/hooks)) | `PreToolUse`, `PostToolUse`, `SubagentStart`, `Stop`, `PreCompact`, `UserPromptSubmit`, `SessionEnd`, `Interrupt` — handlers are `command` or `mcp_tool` ([hooks docs](https://developers.openai.com/codex/hooks)) |
| Packaging | **Plugins** bundle commands, agents, hooks, skills, and MCP servers; `plugin.json` can define an inline MCP server (`mcpServers`, `${CLAUDE_PLUGIN_ROOT}`) ([mcp docs](https://code.claude.com/docs/en/mcp)) | **Plugins + marketplace** (2026-05); MCP servers via `mcp_servers` in `config.toml`; `codex` is also an MCP *client* |
| Event/usage stream | `stream-json` headless output; SubagentStart/Stop hooks | Full app-server JSON-RPC notifications: `turn/started`, `item/started`, `item/completed`, `turn/completed`, `thread/tokenUsage/updated` (`codex-rs/app-server-protocol`) |

**What neither host offers:** in-process tool registration. Neither Claude
Code plugins nor Codex plugins can register a native `fusion_delegate` tool
the way the OpenCode plugin API does. The answer is the same on both:

> **Fusion ships as a sidecar MCP server** (the controller process:
> registry, run state, budget accounting, validation — the code that today
> lives in the OpenCode plugin's `setup()`), **plus a thin per-host bundle**
> (agent definitions, hooks, slash prompts/commands) that connects the host's
> supervisor session to the sidecar's tools and observes its subagents.

This is not a compromise shape — it is the Pi-durable precedent applied at
the host boundary, and it keeps `src/core/` and `src/workspace/` untouched.

## 3. Claude Code port ("Fusion for Claude Code")

Delivery: one **Claude Code plugin** containing:

- `plugin.json` with an inline `mcpServers` entry launching the Fusion
  sidecar (`bun ${CLAUDE_PLUGIN_ROOT}/…/fusion-mcp`).
- `agents/fusion-executor.md` and `agents/fusion-scout.md` — frontmatter
  mirrors of the OpenCode agent definitions. The scout is *hard* read-only:
  `tools: Read, Grep, Glob, WebFetch` → `readOnlyScout: true`. The executor's
  `model:` is written by `/fusion-config` (or generated at install).
- `hooks/hooks.json`: `SubagentStart`/`SubagentStop` matchers on
  `fusion-executor`/`fusion-scout` calling the sidecar (HTTP or an MCP tool
  the sidecar exposes) — the completion-observation channel; optionally a
  `PreToolUse` deny rule while a foreign/stale run owns the workspace
  (the v0.1.9 recovery story, enforced rather than advised).
- `commands/*.md`: `/fusion-run`, `/fusion-status`, `/fusion-config`,
  `/fusion-doctor`, … each a one-line prompt instructing the supervisor to
  call the corresponding MCP tool and relay its output verbatim.

**Worker shape A (recommended v1):** the supervisor delegates through the
host's native `Task` tool to `fusion-executor`, then settles by calling the
sidecar's `fusion_reconcile` with the subagent's summary — the same
delegation → reconciliation contract as OpenCode, with honestly weaker
completion proof (no row-12-style structured notification): capabilities
report `activeTurnReattach: false`, `idempotentSubmission: false`,
`workerEvents: false` (or partial, via SubagentStart/Stop).

**Worker shape B (spike):** the sidecar owns the workers as `claude -p`
subprocesses (`--model`, `--allowedTools`, `--output-format stream-json`,
`--resume`) — full control (abort, usage, retries), the Pi-durable pattern.
Viable per the [headless docs](https://code.claude.com/docs/en/headless);
costs the native thread-inspection UX.

**Model roles (per the porting ask):** supervisor = the Claude Code
session's own model (`/model` — opus/sonnet); executor and scout =
Anthropic models via the agent frontmatter (`haiku` for scout and cheap
executor tiers, `sonnet`/`opus` options), variants mapping to the existing
`WorkerModelConfig.variant`.

## 4. Codex port ("Fusion for Codex")

Delivery: a **Codex plugin/marketplace package** (or a plain repo install
script) containing:

- `config.toml` additions: the sidecar under `[mcp_servers.fusion]`, and
  `[agents]` defaults if desired.
- `.codex/agents/fusion-executor.toml` and `fusion-scout.toml` — the custom
  agent schema (`name`, `description`, `developer_instructions` = the
  executor/scout system prompts; `model`, `model_reasoning_effort` per
  role).
- `hooks.json`: `SubagentStart`/`SubagentStop` with `mcp_tool` handlers →
  the sidecar; `PreToolUse` for the run gate.
- slash prompts (`~/.codex/prompts`/`.codex/prompts`) for `/fusion-run` etc.

**The honest constraint (documented, not hidden):** Codex subagents inherit
the parent's sandbox, provider, and MCP servers; a custom agent file cannot
override them ([subagents docs](https://developers.openai.com/codex/subagents)).
So the scout's read-only-ness is instruction-level plus feature toggles, not
a sandbox boundary → `readOnlyScout: false` in capabilities, and the
executor inherits the supervisor's approval/sandbox policy (documented in
the port's doctor). Claude Code is strictly stronger here — that asymmetry
is exactly what the capabilities table is for.

**Model roles (per the porting ask):** all-OpenAI, as the host intends —
supervisor = the session's model (gpt-6.2-sol/astra), executor =
`fusion-executor.toml`'s `model` (gpt-6-luna default for the cheap tier,
sol for heavy; `model_reasoning_effort` low→ultra as the "variant"), scout =
gpt-6-luna with a read-only instruction set. `/fusion-config` on Codex maps
to rewriting the TOML `model`/`model_reasoning_effort` fields (the file is
the source of truth, so the sidecar edits it and Codex resolves it on the
next spawn).

**Stronger option if shape A proves too loose:** the sidecar drives
`codex exec --json` workers directly (the app-server protocol's
`turn/*`, `item/*`, `thread/tokenUsage/updated` notifications even give the
usage accounting Fusion tracks) — again the Pi-durable pattern.

## 5. Claude Desktop

Desktop's extension model is **packaged MCP servers** (`.mcpb`, one-click
install; Node/Python/binary runtimes; spec open-sourced) and, on the
third-party platform, MCP connectors, skills, and plugins ([desktop
extensions](https://www.anthropic.com/news/desktop-extensions),
[third-party docs](https://claude.com/docs/third-party/claude-desktop/extensions.md)).
The Fusion sidecar packages as a `.mcpb` unchanged — but a Desktop chat is
not a coding harness: it has no equivalent of the supervisor session
running tools against a workspace. Desktop therefore gets the **ops
surface** (status, doctor, guided recovery, resolve) driven by the same
sidecar, while the supervisor role stays in Claude Code. Recommend: ship
the Claude Code plugin first, repackage the sidecar for Desktop last, and
say so plainly in the docs rather than implying Desktop is a full host.

## 6. What is shared, what is built per host

**Ports with zero or trivial change** (evidence: existing multi-host
structure — `src/core/` already serves both shipped hosts unchanged):
controller/workflow/guidance/manifest/budget/scout/recovery; the ownership
registry and resolve CLI (crash-survival semantics are process-level, not
host-level); the v0.1.9 guided-recovery refusal text; the executor/scout
system prompts; tier/cohort model policy.

**Built once, shared by all new hosts:** an MCP server surface
(`src/mcp/server.ts` — the ten tools as MCP handlers) and the extracted
run-service layer. Today the tool implementations live inside the
OpenCode plugin's `setup()` closure; extracting them into a host-neutral
service the OpenCode plugin *and* the MCP server both call is the main
refactor cost of this whole effort (mechanical, high-value: it also
de-duplicates the Pi/OpenCode presentation logic at the service level).

**Built per host:** the `WorkerRuntime` adapter (shape A or B per host),
agent-definition templates + installer, hook wiring, slash prompts,
host doctor, and the model-free acceptance fixtures (the existing
fixture battery is the template — every claim pinned the same way the
OpenCode matrix was).

## 7. Recommended order and honest deltas

1. **Claude Code first** — strongest subagent surface (real tool allowlists,
   plugin-bundled MCP servers, PreToolUse enforcement), the supervisor
   story is native, and the Claude-model role mapping the operator asked
   for lands whole.
2. **Codex second** — the sidecar is already built by then; the delta is
   the TOML agent templates, hooks, and the all-OpenAI role mapping; the
   sandbox-inheritance limitation is reported in capabilities and the
   doctor, never implied away.
3. **Desktop last** — a `.mcpb` repackage of the sidecar as the ops
   surface, with the docs stating plainly that the supervisor lives in
   Claude Code.

Deltas vs the OpenCode host to keep in every port's doctor: settlement
proof is weaker under shape A (textual reconciliation, not structured
subagent notifications); no in-TUI dialog picker (slash text + the host's
own UI); supervisor model switching is host-level (`/model`), not
per-session-Fusion; scout read-only is enforced on Claude Code, advisory on
Codex.

## Sources

- Claude Code: sub-agents, hooks, mcp/plugins, headless/SDK —
  `code.claude.com/docs/en/{sub-agents,hooks,mcp,headless}` (retrieved
  2026-12-09; the features overview confirms plugins bundle skills, hooks,
  subagents, and MCP servers).
- Codex: subagents + custom agent TOML + `[agents]` defaults +
  sandbox-inheritance constraint — `developers.openai.com/codex/subagents`;
  hooks events and `command`/`mcp_tool` handlers —
  `developers.openai.com/codex/hooks`; app-server notification union —
  `github.com/openai/codex` `codex-rs/app-server-protocol`; subagents GA
  v0.115.0 / hooks v0.114.0 / plugins marketplace — codex changelog
  coverage (Mar–May 2026).
- Claude Desktop: `.mcpb` packaged MCP servers —
  `anthropic.com/news/desktop-extensions`,
  `claude.com/docs/third-party/claude-desktop/extensions.md`.
- Repo evidence: `src/core/worker.ts` (the runtime contract),
  `src/pi/durable/backend.ts` (the out-of-process precedent),
  `docs/opencode-contract-matrix.md` (how a host's surfaces get pinned
  before a claim is made).

## Update: slice 1 shipped without plugin packaging (2026-12-09)

The Claude Code port landed cleaner than designed: Claude Code discovers
project-scoped MCP servers (`.mcp.json`), agents (`.claude/agents`), and
commands (`.claude/commands`) from the workspace itself, so the sidecar
self-installs its whole surface with one command
(`bun src/claudecode/install.ts <workspace> [model]`) and no
marketplace/plugin package is needed for v1. The MCP layer is a minimal
in-repo stdio JSON-RPC implementation (`src/mcp/protocol.ts`, zero new
dependencies), the run service (`src/claudecode/service.ts`) drives the
shared FusionController with the Pi-style protocol sequence, and agent
definitions are generated from the shared system prompts — no committed
copies to drift.

Unit-pinned so far: the full start → delegate → reconcile (with diff
evidence) → reset loop over a real git workspace; the foreign-owner
refusal (both the pre-seeded record and the claim-time discovery) with
the v0.1.9 guided recovery; restart reattachment reissuing the same
request identity; stop/configure/doctor; the MCP protocol surface
(handshake, tools/list, tools/call, isError semantics, notifications);
and the workspace installer. Still open from the plan above: the live
acceptance round on a real Claude Code host, hook-based subagent
observation, usage observation, and the Codex port (the sidecar and
protocol layer are host-neutral and carry over directly).

## Update: the Desktop app's local Cowork sessions (2026-12-12)

The Desktop question resolved better than the original plan's "ops
surface only": the Desktop app's local Claude Code sessions (Cowork) are
claude-code processes on the machine and load the same project files the
CLI does — so Fusion's existing workspace install works there unchanged,
and a new user-scope registration
(`bun src/claudecode/install.ts --user`, through the documented
`claude mcp add -s user` path) exposes the fusion tools on every Claude
Code surface at once (CLI, Desktop Cowork, IDE extensions), each session
resolving its own workspace. Two honesty notes shipped with it: the
sidecar's state file is written lazily (opening a project with a
user-scoped server leaves no Fusion state behind), and cloud sessions
("Continue in → cloud", cloud Cowork environments) are explicitly
unsupported — a container has none of the filesystem, git, or ownership
registry the sidecar guards, and the docs say so rather than implying
Desktop cloud is a host. Verified live on the operator's machine: the
user-scope registration connected (`claude mcp list` health check boots
the sidecar through the real host path).

## Update: the Fusion mod — the GUI the operator asked for (2026-12-12)

Claude Code Mods (v2.1.287+, terminal and the Desktop app's Code tab)
turned out to be the exact surface for the operator's ask: "fusion as a
mode with GUI configuration". The repository is now itself a Claude Code
plugin — `.claude-plugin/plugin.json` (manifest + the sidecar as the
`fusion` MCP server via ${CLAUDE_PLUGIN_ROOT}), `hooks/register.js` (the
mod), `agents/` (default executor/scout definitions generated from the
shared prompts, pinned against the generators by a unit test), and a
marketplace manifest for `/plugin install fusion-claudecode`.

The mod draws a band above the prompt (`AbovePrompt`): the live run
summary from the sidecar's new workspace snapshot
(`.claude/fusion-status.json`, written on every persisted state change
and removed on reset — a cache of the manifest, which stays the
authority), a **Start** task input, a free **Status** toast, a
**Model** picker (haiku/sonnet/opus), and **Reset**. The mod also owns
the seven fusion commands (registered with literal names so the
pre-install review lists them; a taken name is skipped gracefully). One
discipline throughout: buttons and commands only submit the same
instructions a typed command would, so the supervisor session stays the
protocol's only driver — the mod is a view and a launcher, never a
second controller.

Verification: `claude plugin validate` passes with the full trust listing
(handled events, calls, spelled command names, the mcp server, both
agents); ten unit tests pin the mod (registrations and immediate flags,
taken-name tolerance, the display-only free status path, the instruction
turns, the band tree with its buttons, the model picker's submit, the
task input's submit, honest parsing); the sidecar snapshot has its own
service tests; `hooks/register.d.ts` declares the mod's contract for the
TypeScript suite.

## Update: the mode and the guard (2026-12-12)

The operator's ask - fusion as a mode with auto model and manual
approve, like the OpenCode /fusion agent switch - landed on the two
mechanisms Claude Code actually offers: the mode is a plugin output
style (`fusion-claudecode:fusion` in /output-style, the supervisor
protocol armed as the session's standing behavior), and manual approve
is the mod's Bash tool.call guard that holds destructive commands during
an active run with a Run it / Refuse question whose safe default
refuses. Auto model is already the design: the roles pick their models
through /fusion-config and the supervisor's own model is the session's.

## Update: the doctor learns plugin context (2026-12-12)

The operator's validate round surfaced that the sidecar's doctor warned
about missing agents on a fresh plugin install: it only looked at the
workspace's `.claude/agents`. Claude Code exports `CLAUDE_PLUGIN_ROOT`
to plugin stdio MCP servers, so the sidecar now treats the plugin's own
agents directory as the primary contribution when launched as the
plugin, names every source it sees, reports the shipped models
(executor sonnet, scout haiku) read from the plugin's agent files, and
keeps the workspace-install warning with its advice actually rendered.
One open question for the live round: with BOTH the plugin's namespaced
agents (`fusion-claudecode:fusion-executor`) and workspace
`.claude/agents` files present, which one a Claude Code session resolves
for "the fusion-executor subagent" is host behavior — the doctor now
states it factually (the workspace files carry the configured model)
rather than guessing.

## Update: the mode switch and per-role models (2026-12-12, v0.4.2)

The output style alone did not make a mode the operator could see or
switch, and the mod now owns both. `/fusion on|off|takeover` is saved per
workspace: prompts carry the supervisor instructions and the main
session's file edits are refused. Executor and scout models are chosen
separately in `.claude/fusion-config.json` and applied to the agent launch,
so the plugin no longer writes `.claude/agents` files. That settles the
open question above: the delegation package names the namespaced agent.
The mod is no longer only a launcher, since mode and model changes are
saved by the mod itself; runs are still driven by the supervisor alone.

## Update: supervisor configuration and the input color (2026-12-12, v0.4.3)

The mod now sets the supervisor's model and effort per request
(`turn.step`) while the mode is on, so the supervisor is no longer only the
`/model` selection. A mod cannot select a custom theme, so the red input box
is made by editing the active theme file, which the host reloads live.
