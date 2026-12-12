# Fusion Harness Extension

Plan with a supervisor. Delegate implementation to an executor. Review the actual changes before finishing.

Fusion runs as a harness extension — a **Pi extension**, an **OpenCode plugin**, or a **Claude Code plugin** (a live mod with GUI configuration, the fusion commands, the agents, and the sidecar MCP server) today, with more harnesses to come. Each agent has its own conversation and works in the same project directory.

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

## What you get

- **Separate roles:** the supervisor plans and reviews; the executor edits and runs checks.
- **Independent model choices:** use a stronger supervisor and a cheaper executor. The scout uses the executor model.
- **Read-only scouting:** investigate the codebase without filling the supervisor's context with search output.
- **Review based on evidence:** structured worker reports, actual Git changes, check results, and blockers.
- **Bounded revisions:** up to three revisions and one final fix before the closing summary.
- **Visibility:** run status, token/cost accounting, and Pi progress displays. Missing usage is reported as incomplete.
- **Recovery controls:** persisted run records and workspace ownership guard against conflicting work after an interruption.

| | Pi | OpenCode |
| --- | --- | --- |
| Worker runtime | Pi SDK sessions; optional Durable backend | Native subagent sessions |
| Model selection | Price-tiered picker and curated model cohort | Host catalog through `fusion_configure` and the `/fusion-models` TUI picker |
| Start a task | `/fusion <task>` | `/fusion-run <task>` |
| Persistent mode | `/fusion-mode` toggle | `/fusion-mode on` / `off` |
| Dependencies | Compatible Pi host packages | No Pi SDK dependencies |

## Installation

### OpenCode quick start

For Fusion **0.4.0+**, use a live-accepted OpenCode host — **2.2.3–2.2.5** or
**2.4.1–2.4.2** — and Bun for native Git installation:

```sh
opencode plugin add 'github:liodali/fusion-harness-extension#v0.4.0'
```

Restart OpenCode, then use `/fusion-config` and `/fusion-run <task>`. The
plugin registers all three agents automatically. The version tag must exist
on GitHub; older tags lack the OpenCode server export.

Alternatively, download a package artifact (OpenCode **2.2.3–2.2.5, 2.4.1–2.4.2**):

1. Open this repository's **Actions → Package OpenCode plugin** workflow.
2. Select **Run workflow**, or open a successful run for a `v*` tag or relevant pull request.
3. Download the `fusion-opencode-<commit>` artifact and extract it. It contains
   `fusion-opencode-<version>.tgz`, `fusion-harness-extension-<version>.tgz`, and
   `SHA256SUMS`.

Verify the download from its extracted directory (`shasum -a 256 -c SHA256SUMS`
on macOS, or `sha256sum -c SHA256SUMS` on Linux). Then install in your project,
replacing the tarball path with your download:

```sh
cd /path/to/your/project
bun add /path/to/fusion-opencode-0.4.0.tgz
```

Then add the plugin to your project's `opencode.json(c)`. **Append to the
existing `plugins` array — do not replace the file**, or you will lose your
configured providers, plugins, and permissions:

```jsonc
// opencode.jsonc — merge into your existing configuration
{
  // ...your existing providers, permissions, and other settings...
  "plugins": [
    // ...your existing plugin entries, if any...
    "./node_modules/fusion-opencode"
  ]
}
```

Only if the project has no configuration file at all:

```sh
printf '{"plugins":["./node_modules/fusion-opencode"]}\n' > opencode.json
```

Restart OpenCode in that project. The plugin contributes the `fusion`,
`fusion-executor`, and `fusion-scout` agents by itself — no agent files to
copy. Configure your provider credentials through OpenCode, then try:

```text
/fusion-run Implement a small improvement and verify it with the relevant checks.
/fusion-config list
/fusion-config opencode-go/glm-5.3-flash
/fusion-models
/fusion-status
/fusion-stats
/fusion-clean
```

`/fusion-run` starts the Fusion supervisor, which delegates to the executor and
reviews its work. `/fusion-config` shows or sets the executor and scout model
(`list [filter]` for catalog choices, `<provider>/<model> [variant]` to select —
validated against the host catalog, split on the first slash so model IDs with
slashes work, saved across restarts). The supervisor's model is the
session's own — the TUI picker (`/fusion-config` with no arguments, or
`/fusion-models`, also in the command palette) offers BOTH roles, selects
from the host catalog with variants included, and switches the supervisor
through the host's session model switch while the executor/scout pick
applies through `/fusion-config`
with the same validation. OpenCode uses `/fusion-mode` (no arguments shows
the current mode) and `/fusion-mode on` / `/fusion-mode off` for persistent
mode, which `/fusion-status` also reports. After an interruption, use
`/fusion-resume` and follow its recovery instructions. To diagnose an
install — versions, registered tools and agents, model availability, backend
capabilities, ownership storage, and recovery conflicts — run
`/fusion-doctor`; it is local and read-only, and `/fusion-doctor auth`
reports credential configuration without ever making a billed request.

Fusion also shows a compact executor activity card
in OpenCode 2.2.5+. Click **Stop executor**, run `/fusion-stop`, or ask the
supervisor to stop it. The feedback shows the last observed activity; a stop
request is not proof that the executor has finished. Check `/fusion-status`
and `/fusion-resume`, inspect partial edits, and reconcile retained work
before cleanup. On Pi, asking the supervisor to stop calls `fusion_stop`,
which aborts the live executor conversation (durable or session backend),
refuses further executor and scout work for the run, and returns the same
style of deterministic recap. These controls ship in the v0.1.4 release; the activity card and stop
surfaces are live-accepted on the hosts above in v0.1.5.

The dedicated package has no dependencies (no Pi SDKs, no plugin SDK). The
workflow uploads a package artifact; it does not publish to npm or create a
GitHub release, so `opencode plugin add fusion-opencode` becomes available
only after publication. For local packaging, run `npm run
build:opencode-package && npm pack ./dist/fusion-opencode` and install the
resulting tarball using the same steps. The legacy manual install (Pi package
plus copied agent files) still works — see the
[operating guide](docs/install.md) before mixing the two.

### Pi project-local development

Clone or copy this repository and launch `pi` from the repository root. Pi auto-discovers `.pi/extensions/fusion.ts` after the project is trusted, and that file loads `src/index.ts`.

### Local Pi package

From the package root:

```bash
pi install ./
```

The `pi.extensions` field in `package.json` points Pi at `./src/index.ts`.

### Pi one-off

```bash
pi --extension ./src/index.ts
```

## Commands at a glance

| Goal | Pi | OpenCode |
| --- | --- | --- |
| Configure models | `/fusion-config` | `/fusion-config` |
| Start a task | `/fusion <task>` | `/fusion-run <task>` |
| Inspect current work | `/fusion-status` | `/fusion-status` |
| Stop an executor | Ask the supervisor (`fusion_stop`) | `/fusion-stop` (development version) |
| Inspect usage | `/fusion-stats [N]` | `/fusion-stats` |
| Inspect recovery options | `/fusion-resume` | `/fusion-resume` |
| Release resources after work settles | `/fusion-clean` | `/fusion-clean` |
| Diagnose an install (local, read-only) | `/fusion-doctor` (`auth` probe) | `/fusion-doctor` (`auth` probe) |

## Know before using

- Workers edit your real working tree and run with the host's permissions. Review changes before committing.
- Pi and OpenCode processes sharing workspaces must use the same `FUSION_OWNERSHIP_DIR` (the default is `~/.local/state/fusion/ownership`).
- Recovery depends on the backend and available completion evidence. Interrupted work may need manual inspection and explicit operator resolution; commands can have side effects even when their outcome is uncertain.
- Pi Durable is experimental. Native Pi supervisor acceptance still has open cases; OpenCode restart completion delivery has an upstream limitation.
- Pi model tiers depend on catalog pricing and a maintained model-family allowlist.

See the [install and operating guide](docs/install.md) for credentials, dependency versions, configuration, and recovery. The [OpenCode readiness report](docs/opencode-testing.md) records verified behavior and remaining limitations.

## Development

```sh
bun install
bun test
bun run typecheck
bun run test:clean-install
```

| Location | Purpose |
| --- | --- |
| `src/core/` | Shared workflow, worker contracts, and run manifests |
| `src/index.ts`, `src/pi/` | Pi entrypoint and runtime adapters |
| `src/opencode/` | OpenCode plugin and native subagent adapter |
| `src/workspace/` | Git evidence and workspace ownership |
| `examples/opencode/agents/` | Supervisor, executor, and scout definitions |
| `test/` | Unit tests and opt-in native integration fixtures |
| `.github/workflows/package-opencode.yml` | Package checks and downloadable build artifacts |

Model-consuming integration checks are opt-in; commands are listed in the [operating guide](docs/install.md#verifying-your-install).

## License

MIT. Independent community project; not affiliated with Cognition or Devin.
