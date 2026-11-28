# Orca plugins

Two read-only status plugins for the Orca desktop app:

- **Loop board** shows agents, loop runs and open pull requests that need attention.
- **Drift light** runs configured check commands and shows their latest results.

## Install and configure

Install each plugin from a Git tag, using Orca's plugin CLI:

```sh
orca plugin install https://github.com/rknightion/orca-plugins/tree/v0.1.0/plugins/loop-board
orca plugin install https://github.com/rknightion/orca-plugins/tree/v0.1.0/plugins/drift-light
```

Review the requested access in Orca before approving a plugin. These trusted workers run commands
with your account's environment. Configure only commands and executables you trust.

Use the [loop-board example](plugins/loop-board/example.json) and the
[drift-light example](plugins/drift-light/example.json) as starting points. Save your own
configuration as `~/.config/orca-plugins/loop-board.json` and
`~/.config/orca-plugins/drift-light.json`, or set each plugin's `configPath`. The files must be
owned by your account and not writable by group or others. Keep machine-specific values out of
this repository.

## Develop

With Node 24 and just installed, run `just setup` and `just check`. See the repository's
contributor instructions for the leak gate and Orca test requirements.
