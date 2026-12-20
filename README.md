# orca-plugins - Status plugins for Orca desktop

[![CI](https://github.com/rknightion/orca-plugins/actions/workflows/ci.yml/badge.svg)](https://github.com/rknightion/orca-plugins/actions/workflows/ci.yml)
[![Latest tag](https://img.shields.io/github/v/tag/rknightion/orca-plugins?label=tag)](https://github.com/rknightion/orca-plugins/tags)
[![Orca](https://img.shields.io/badge/Orca-%3E%3D1.4.278-003f40)](https://github.com/stablyai/orca)
[![MIT licence](https://img.shields.io/github/license/rknightion/orca-plugins)](LICENSE)

Two read-only status-bar and panel plugins for the [Orca](https://github.com/stablyai/orca) desktop app, written in TypeScript for Orca's declarative UI and trusted-worker plugin API (`>=1.4.278`).

- **Loop board** monitors active coding agents, autonomous loop runs, stalls, rate limits, default-branch health and pull requests that need attention. Clicking an agent switches Orca to its terminal without sending input; clicking a pull request opens it in the browser without modifying it.
- **Drift light** runs configured read-only checks on a schedule, groups results, keeps a 24-run history per check and lets you acknowledge known failures by output fingerprint without hiding them.

## Plugins at a glance

| Plugin | Status surface | Capabilities | Documentation |
| --- | --- | --- | --- |
| **Loop board** (`plugins/loop-board`) | Active agents, blocked lanes, stalled roots, needs-you items, closeouts, rate limits and PRs | `settings:own`, `notifications:show` | [Loop board README](plugins/loop-board/README.md), [example config](plugins/loop-board/example.json) |
| **Drift light** (`plugins/drift-light`) | Grouped pass/drift/error checks, 24-dot history, fingerprint acknowledgements and copy-only fix hints | `settings:own`, `storage:own` | [Drift light README](plugins/drift-light/README.md), [example config](plugins/drift-light/example.json) |

## How it works

```mermaid
flowchart LR
    subgraph Sources["Configured read-only sources"]
        OrcaCLI["Orca CLI (agents and environments)"]
        RunStatus["run-status and agent-history (optional)"]
        GH["GitHub CLI (pull requests and default branch)"]
        Checks["Scheduled read-only check commands"]
    end

    subgraph Workers["Orca trusted workers"]
        LB["Loop board worker"]
        DL["Drift light worker"]
    end

    subgraph UI["Orca desktop"]
        Status["Status bar items"]
        Panels["Sidebar panels"]
        Notify["Desktop notifications"]
        Storage["Plugin storage (acknowledgements and history)"]
    end

    OrcaCLI --> LB
    RunStatus --> LB
    GH --> LB
    LB --> Status
    LB --> Panels
    LB --> Notify

    Checks --> DL
    DL --> Status
    DL --> Panels
    DL <--> Storage
```

Both plugins are read-only by design - neither spawns a local shell, writes to agent terminals, runs fix hints, nor mutates GitHub pull requests.

## Quick start

Install either plugin from a Git tag using Orca's plugin CLI:

```sh
orca plugin install https://github.com/rknightion/orca-plugins/tree/v0.2.0/plugins/loop-board
orca plugin install https://github.com/rknightion/orca-plugins/tree/v0.2.0/plugins/drift-light
```

Review the requested access in Orca before approving a plugin. These trusted workers run commands with your account's environment - configure only commands and executables you trust.

Copy the [loop-board example](plugins/loop-board/example.json) or the [drift-light example](plugins/drift-light/example.json) to `~/.config/orca-plugins/loop-board.json` and `~/.config/orca-plugins/drift-light.json` (or set each plugin's `configPath` in Orca settings), then restrict permissions:

```sh
mkdir -p ~/.config/orca-plugins
# Save your edited loop-board.json and/or drift-light.json there, then:
chmod 600 ~/.config/orca-plugins/*.json
```

Configuration files must be owned by your account and not writable by group or others. Keep machine-specific values out of this repository. Full field references live in the [Loop board](plugins/loop-board/README.md) and [Drift light](plugins/drift-light/README.md) plugin docs.

## Develop

With Node 24 and `just` installed, run `just setup` and `just check`. See [AGENTS.md](AGENTS.md) for the leak gate, binary-file policy and Orca kit test requirements.
