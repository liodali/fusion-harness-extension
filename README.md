# Fusion Harness Extension

**Plan with a supervisor. Delegate to an executor. Review the real changes before finishing.**

Fusion runs inside **Pi**, **OpenCode**, and **Claude Code**. Each agent has its own conversation and works in the same project directory.

[How it works](#how-it-works) · [Quick start](#quick-start) · [Commands](#commands) · [Before you use it](#before-you-use-it) · [Docs](#documentation)

## How it works

```mermaid
flowchart LR
    U[Your task] --> S[Supervisor: plan and review]
    S -->|Self-contained brief| E[Executor: implement and verify]
    S -->|Read-only questions| C[Scout: investigate]
    C -->|Findings and file references| S
    E --> W[Shared working tree]
    W -->|Review actual changes| S
    S -->|Revise when needed| E
    S --> F[Final acceptance check and summary]
```

- **Separate roles.** The supervisor plans and reviews, the executor edits and checks, the scout investigates read-only.
- **Your choice of models.** Pair a stronger supervisor with a cheaper executor.
- **Evidence-based review.** Worker reports are checked against the actual Git changes.
- **Bounded revisions.** Up to three revisions and one final fix.
- **Scout model.** The scout runs on the executor's model by default; `/fusion-config scout supervisor` moves it to the supervisor's, saved per workspace on OpenCode and Claude Code (on Claude Code: `fusion_configure` role scout, model `executor` or `supervisor`). With the default, the supervisor can still send one scout call per run to its own model, with low thinking on Pi, to check a finding (`fusion_scout` with `model: "supervisor"`).
- **Mid-run amendments.** A message you send while a run is in progress is added to the current task, not started as a new one. The revision that applies it does not count toward the three. On Pi this applies to what you type while the agent works; on OpenCode to any message sent to the run's session; on Claude Code the plugin asks the supervisor to record it with `fusion_amend`, from its next step.
- **Recovery.** Run records and workspace ownership prevent conflicting work after an interruption.

## Quick start

### Claude Code

Needs CLI **2.1.287+** and Bun.

```text
/plugin install fusion-claudecode --marketplace liodali/fusion-harness-extension
/fusion on
<task>
```

You get a live band above the prompt (**Mode**, **Start**, **Models**, **Reset**; in the desktop app it folds to one **Fusion on/off** button that opens it), the fusion commands, and the executor and scout agents. With Fusion mode on, requests that change files go through the executor and the supervisor's own edits are refused. In that mode the input box turns red, `fusion on` shows beside the permission mode, the supervisor stays on your `/model` selection unless you pick a tier for it, the executor runs Sonnet at xhigh, and the scout follows the executor's model. Change any role with `/fusion-config supervisor|executor|scout <model> <effort>`. [More →](docs/install.md#installing-for-claude-code)

### OpenCode

Needs OpenCode **2.2.3–2.2.5** or **2.4.1–2.4.2**, and Bun.

```sh
opencode plugin add 'github:liodali/fusion-harness-extension#v0.4.3'
```

Restart OpenCode, then:

```text
/fusion-config
/fusion-run <task>
```

All three agents register automatically. To install from a downloaded package instead, see the [OpenCode guide →](docs/install.md#installing-for-opencode)

### Pi

From a checkout of this repository:

```sh
pi install ./
```

Then:

```text
/fusion-config
/fusion <task>
```

For one-off and project-local setups, see the [Pi guide →](docs/install.md#installing-for-pi)

## Commands

| Goal | Pi | OpenCode | Claude Code |
| --- | --- | --- | --- |
| Start a task | `/fusion <task>` | `/fusion-run <task>` | `/fusion-run <task>` |
| Choose models | `/fusion-config` | `/fusion-config` | `/fusion-config supervisor\|executor\|scout <model> <effort>` |
| Persistent mode | `/fusion-mode` | `/fusion-mode on\|off` | `/fusion on\|off` |
| Check progress | `/fusion-status` | `/fusion-status` | `/fusion-status` |
| Stop the executor | Ask the supervisor | `/fusion-stop` | `/fusion-stop` |
| See usage | `/fusion-stats [N]` | `/fusion-stats` | Not observed |
| Recover a run | `/fusion-resume` | `/fusion-resume` | `/fusion-resume` |
| Release the workspace | `/fusion-clean` | `/fusion-clean` | `/fusion-clean` |
| Diagnose the install | `/fusion-doctor` | `/fusion-doctor` | `/fusion-doctor` |

## Before you use it

> [!WARNING]
> Workers edit your real working tree with the host's permissions. Review changes before committing.

- **Shared workspaces:** Pi and OpenCode processes must use the same `FUSION_OWNERSHIP_DIR` (default `~/.local/state/fusion/ownership`).
- **Interrupted work** may need manual inspection. A command can have side effects even when its outcome is uncertain.
- **A stop request** is not proof the executor has finished. Check `/fusion-status`.
- **Claude cloud sessions** are unsupported. Terminal, IDE, and local Desktop sessions work.
- **Still maturing:** Pi Durable is experimental. Native Pi supervisor acceptance has open cases, and OpenCode restart recovery has an upstream limitation.

## Documentation

| Guide | What's in it |
| --- | --- |
| [Install and operate](docs/install.md) | Setup, model configuration, budgets, updating |
| [Recovery](docs/install.md#recovery-what-is-automatic-what-needs-an-operator-what-is-blocked) | What is automatic and what needs you |
| [Verify an install](docs/install.md#verifying-your-install) | Model-free and opt-in live checks |
| [OpenCode readiness](docs/opencode-testing.md) | Verified behavior and known limits |

## Development

```sh
bun install
bun test
bun run typecheck
bun run test:clean-install
```

| Location | Purpose |
| --- | --- |
| `src/core/` | Shared workflow, worker contracts, run manifests |
| `src/index.ts`, `src/pi/` | Pi extension |
| `src/opencode/` | OpenCode plugin |
| `src/claudecode/`, `src/mcp/` | Claude Code sidecar |
| `hooks/`, `output-styles/`, `.claude-plugin/` | Claude Code plugin surfaces |
| `src/workspace/` | Git evidence and workspace ownership |
| `test/` | Unit and integration tests |

## License

MIT, see [LICENSE](LICENSE). Independent community project, not affiliated with Cognition or Devin.
