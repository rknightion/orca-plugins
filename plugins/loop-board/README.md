# Loop board

Loop board is an Orca desktop plugin. Its status item shows working agents, agents or lanes that need input, and pull requests that need attention. Click it to open the board. The board also shows recent loop runs and keeps the last good rows when a source fails.

## Configuration

Copy the [example](example.json) to `~/.config/orca-plugins/loop-board.json`, or set `configPath` in Orca's plugin settings. Replace the example environment and owner names with your own. Your account must own the file, and group and others must not be able to write it.

| Field | Meaning |
| --- | --- |
| `orcaCli` | Orca executable on `PATH` or an absolute path. |
| `environments` | Non-empty list of Orca environment names. Each is polled separately. |
| `agentHistoryCli` | Optional `agent-history` executable. Omit it to hide loop runs. |
| `ghCli` | Optional `gh` executable. Omit it to hide pull requests. The CLI must already be authenticated in Orca's environment. |
| `owners` | GitHub users or organisations whose repositories count. An empty list applies no owner filter. |
| `reviewWaitMinutes` | Age of passing checks after which a PR without a review on its current head needs attention. Default 20, range 1 to 1440. |
| `blockedAfterSeconds` | Time from the first sighting of an agent or lane needing input until the board goes red. Default 60, range 10 to 3600. |

Agents poll every 20 seconds, loop runs every 2 minutes, and pull requests every 3 minutes. **Refresh now** starts each configured source that is not already running. The worker checks for configuration changes each minute and stops polling if the file is missing or invalid.

The worker runs the configured executables without a shell. Configure only executables you trust. Orca's approval covers the trusted worker and access to its own settings. Rows and agent messages are held in memory only. The plugin does not send notifications or change pull requests; pressing a GitHub pull request row opens it in the browser.
