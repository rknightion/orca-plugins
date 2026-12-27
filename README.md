# Drift light for Orca desktop

[![CI](https://github.com/rknightion/orca-plugins/actions/workflows/ci.yml/badge.svg)](https://github.com/rknightion/orca-plugins/actions/workflows/ci.yml)
[![Latest tag](https://img.shields.io/github/v/tag/rknightion/orca-plugins?label=tag)](https://github.com/rknightion/orca-plugins/tags)
[![Orca](https://img.shields.io/badge/Orca-%3E%3D1.4.278-003f40)](https://github.com/stablyai/orca)
[![MIT licence](https://img.shields.io/github/license/rknightion/orca-plugins)](LICENSE)

Drift light is a status bar and sidebar plugin for [Orca](https://github.com/stablyai/orca)
that runs your read-only checks on a schedule. See which checks found drift or failed to run,
view recent results and output, or acknowledge a known failure while keeping it visible in the
panel.

[Install Drift light](#quick-start) · [Configure your checks](plugins/drift-light/README.md#configuration)

## How it works

```mermaid
flowchart LR
    subgraph Sources["Configured read-only sources"]
        Checks["Scheduled read-only check commands"]
    end

    subgraph Workers["Orca trusted workers"]
        DL["Drift light worker"]
    end

    subgraph UI["Orca desktop"]
        Status["Status bar item"]
        Panels["Sidebar panel"]
        Storage["Plugin storage (acknowledgements and history)"]
    end

    Checks --> DL
    DL --> Status
    DL --> Panels
    DL <--> Storage
```

Drift light runs check commands without a shell and never runs fix hints.

## Quick start

Install the Drift light folder from a [Git tag](https://github.com/rknightion/orca-plugins/tags)
using Orca's plugin CLI. The URL includes the folder that contains the plugin manifest.

```sh
orca plugin install https://github.com/rknightion/orca-plugins/tree/v0.2.0/plugins/drift-light
```

Review the requested access in Orca before approving the plugin. The trusted worker runs commands with your account's environment, so configure only commands and executables you trust.

Copy the [Drift light example](plugins/drift-light/example.json) to `~/.config/orca-plugins/drift-light.json` (or set `configPath` in Orca settings), then restrict permissions:

```sh
mkdir -p ~/.config/orca-plugins
# Save your edited drift-light.json there, then:
chmod 600 ~/.config/orca-plugins/drift-light.json
```

The configuration file must be owned by your account and not writable by group or others. Keep machine-specific values out of this repository. For the full field reference, see the [Drift light documentation](plugins/drift-light/README.md).

## Loop board

Loop board has been removed from the current source tree. If you installed it previously,
see the [release notes](CHANGELOG.md).

## Develop

With Node 24 and `just` installed, run `just setup` and `just check`. See [AGENTS.md](AGENTS.md) for the leak gate, binary-file policy and Orca kit test requirements.
