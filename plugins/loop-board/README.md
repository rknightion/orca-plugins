# Loop board

Loop board is an Orca desktop plugin. Its status item shows working agents, agents or lanes that need input, pull requests that need attention, and stalled loop roots. Click it to open the board. When configured, the board also shows items a loop needs you to act on. It keeps the last good rows when a source fails.

## Configuration

Copy the [example](example.json) to `~/.config/orca-plugins/loop-board.json`, or set `configPath` in Orca's plugin settings. Replace the example environment and owner names with your own. Your account must own the file, and group and others must not be able to write it.

| Field | Meaning |
| --- | --- |
| `orcaCli` | Orca executable on `PATH` or an absolute path. |
| `environments` | Non-empty list of Orca environment names. Each is polled separately. |
| `agentHistoryCli` | Optional `agent-history` executable. Omit it to hide the catalogue Loops section and leave priced costs unavailable. |
| `ghCli` | Optional `gh` executable. Omit it to hide pull requests. The CLI must already be authenticated in Orca's environment. |
| `owners` | GitHub users or organisations whose repositories count. An empty list applies no owner filter. |
| `reviewWaitMinutes` | Age of passing checks after which a PR without a review on its current head needs attention. Default 20, range 1 to 1440. |
| `blockedAfterSeconds` | Time from the first sighting of an agent or lane needing input until the board goes red. Default 60, range 10 to 3600. |
| `runStatus` | Optional map of environment names to non-empty command argv prefixes. Omit an environment to disable this source there. |
| `needsYouRedMinutes` | Needs-you items turn red when older than this many minutes, measured from their first successful poll. Default 30, range 1 to 1440. |
| `wakeGraceMinutes` | Grace period after a root's reported wake deadline. Default 10, range 0 to 1440. |
| `noMergeWarnHours` | An open run with no merge for longer than this many hours gets an amber warning. At 3 hours it goes red. The wait starts at the later of the repository's last merge and the run start. There is no warning while the last merge time is unknown, because the lookup failed or the repository has never merged a pull request. Default 2.5, range 0.01 to 3. |
| `silentMinutes` | Minutes of unchanged observations of a working root before an amber warning. Default 45, range 1 to 1440. |
| `notifyLoopDone` | Notify when an observed open run closes. Boolean, default true. |
| `notifyNeedsYou` | Notify when a successful run-status poll finds a new item for the Needs you section. Boolean, default true. |
| `rateLimitWarnPercent` | Amber threshold for recent rate-limit usage while a loop is running. Default 80, range 0 to 100. |

Agents poll every 20 seconds, loop runs every 2 minutes, and pull requests every 3 minutes. **Refresh now** starts each configured source that is not already running. The worker checks for configuration changes each minute and stops polling if the file is missing or invalid.

## Run status and stalls

The optional `runStatus` command is a read-only executable you supply. It must print run-status v1 JSON, with `run: null` if there is no run, or exit 2 with a short reason on stderr if it fails. The worker appends the absolute workspace path to the configured argv prefix. Each checkout starts polling as soon as an agent poll discovers a loop root, then every 60 seconds with a 20-second timeout. A checkout's polls do not overlap.

For example, a local prefix is `["run-status", "--json"]`. For a remote environment, the prefix can be `["ssh", "-o", "BatchMode=yes", "example.invalid", "run-status", "--json"]`. The worker does not use a local shell. If the executable is named `ssh`, it quotes the appended path for a POSIX login shell when needed and refuses control characters. Any other remote transport wrapper must pass the path safely itself. Configure only executables and arguments you trust.

The board recognises a top-level agent titled exactly `pi loop run-YYYYMMDD-n` or `claude loop run-YYYYMMDD-n`. The run id in that title must match the checkout's status for needs-you, no-merge and silent-root items. The Needs you section lists requests, parked items and unattended runs with open requests. Closed runs do not add active items.

Missed wake needs only the agents source. The root's last nonblank message line must be `WAITING: <what> until <time>`. Use `YYYY-MM-DDTHH:MM`, optionally with seconds (and fractional seconds) and `Z` or a numeric offset. A missing offset means UTC. The root must have entered its state before the deadline, and the grace period must have passed. Stall checks use fresh successful observations, not just time passing on an old snapshot. A silent root must still be working with the same state start time and message.

## Running loops and closeouts

Matching run roots have a card in place of their flat agent row. A card shows elapsed time, a waiting deadline if known, live lanes and the open pull requests for that repository. The optional session cost poll runs every five minutes. It uses the newest session with the same workspace path and shows only that session's priced cost.

Press a routable agent row or **Focus root** to switch Orca to that terminal. The board only runs a terminal switch on press and shows a failure inline. It never sends terminal input.

A run-status closeout stays visible until dismissed. Closeouts with decisions still needed turn the light amber unless a higher-priority problem is present. Dismissal lasts until the worker restarts. On startup, the worker shows closeouts it can rediscover from the last 12 hours. Run-status v1 has no close time, so it uses a nearby catalogue finish when available, or the run start as a conservative bound. A checkout with no discoverable root cannot be polled for new closeouts.

## Rate limits and default branches

With `agentHistoryCli` configured, the board reads the latest usage sample per agent, limit and window every five minutes. Samples older than six hours are not shown. The gauge shows usage and time to reset. While a loop is running, usage at the configured threshold is amber and usage at 95% or more is red. The same usage is neutral when no loop is running.

With `ghCli` and `runStatus` configured, one query every three minutes checks the default branches for repositories with fresh observations of a running loop. A `FAILURE` or `ERROR` rollup shows `main red: owner/name`; pending checks do not colour the board. No query is sent when there are no running repositories.

## Desktop notifications

Orca approval is required for the trusted worker, its own settings and desktop notifications. Only successful run-status polls can notify. The first successful poll for each checkout is silent, including when it finds no run. A finish notice gives only the repository name and closeout counts. A needs-you notice points to the board without including item text. Identical needs-you text alerts once per checkout and run, even if it comes back after disappearing.

Rows, agent messages and notification history are held in memory only. If the worker's notification history fills up, it stops tracking new identities rather than risking repeat alerts. The plugin does not change pull requests; pressing a GitHub pull request row opens it in the browser.
