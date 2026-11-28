# Drift light

Drift light runs read-only checks in the Orca desktop worker. Green means every check
passed or its current failure was acknowledged. Amber means a check found drift or could
not determine the result, and that failure has not been acknowledged. Open the panel
from the status item to see each result and its output, or to run a check now.

## Acknowledging a known failure

Choose **Acknowledge** on a Drift or Error row to stop that failure affecting the light.
The row still shows its actual result and output, with a muted **Acknowledged** badge.
Choose **Unacknowledge** to count the failure again. A clean result, a different result
or exit code, or different text in the output tail clears the acknowledgement. Changes
only to runs of digits in the tail (such as timestamps) do not clear it.

Acknowledgements use Orca's plugin storage (`storage:own`, which requires approval).
Only the check ID, a SHA-256 fingerprint and the time of acknowledgement are saved.
After a restart, an acknowledgement takes effect only when the same ID reports the
same failure. If storage is unavailable, checks still run and acknowledgements may not
survive a restart.

During a configuration reload, unchanged check definitions keep their acknowledgements.
Replacing or removing a check clears its acknowledgement; changing the configuration
path or refusing an invalid or unreadable configuration clears them all. Definitions
are not stored, so after a restart, a replacement using the same ID and producing
exactly the same fingerprint cannot be distinguished.

## Groups, history and fix hints

Group checks with `group`, for example by host. Groups appear in the order their first
check appears in the file. Checks stay in config order within each group, and ungrouped
checks come last. This does not change the order used by **Run all now**.

Each check shows up to 24 completed results as dots, oldest first. The worker uses the
same `storage:own` permission to save just the result and time against each check ID,
separately from acknowledgements. The history is restored on restart; it does not include
commands, output or pending runs. Removing a check from a valid config drops its history.

A Drift or Error row, including an acknowledged one, shows any configured `fix` as
selectable text under **To fix, run:**. Drift light never runs that text or offers an
action to run it. Review the hint before using it yourself.

## Configuration

Use [example.json](example.json) as a starting point. Replace the example commands with
checks you trust. Save the file at `~/.config/orca-plugins/drift-light.json`, or choose
another path under **Configuration file** in the plugin settings. The file must be owned
by the user running Orca and must not be group- or world-writable (`chmod 600` is suitable).
Keep machine-specific configuration outside this repository.

| Field | Meaning |
| --- | --- |
| `orcaCli` | Orca CLI executable (absolute path or a name on the worker's `PATH`), used to open the panel. |
| `concurrency` | Maximum number of checks running at once, an integer from 1 to 4. Default 2. |
| `checks` | Array of check definitions, in the order used by **Run all now**. |

Each check takes these fields:

| Field | Meaning |
| --- | --- |
| `id` | Unique non-empty identifier. |
| `label` | Non-empty name shown in the panel and tooltip. |
| `group` | Optional group label shown in the panel. |
| `fix` | Optional literal fix hint, a string of up to 300 characters. Display only. |
| `argv` | Non-empty array: the executable followed by its arguments. The worker does not run a shell or expand arguments. |
| `everyMinutes` | Interval from 5 to 1440 minutes. Default 60. |
| `timeoutSeconds` | Timeout from 5 to 3600 seconds. Default 300. |
| `okExitCodes` | Integer exit codes that mean success. Default `[0]`. |
| `driftExitCodes` | Integer exit codes that mean drift. Default `[1]`. Takes precedence over a success code. |
| `driftIfOutputContains` | Optional literal, case-sensitive substring. A match in retained stdout means drift, irrespective of the exit code. |

A timeout or failure to start always means error, as does an exit code not otherwise
classified. The worker retains up to 1 MiB per output stream for a run. The panel shows
up to the last 20 lines and 4 KiB of that retained output (stdout followed by stderr).

Only configure read-only commands. The trusted worker runs them under your user account,
with its environment. For remote checks, use non-interactive SSH with a connection timeout,
and pass one simple remote command with no shell syntax. SSH hands the command to the
remote login shell. Put anything more complex in a trusted script on that host.

The first scheduled pass starts 30 seconds after startup. Each check then keeps its own
interval and skips a tick if already running or queued. The worker looks for configuration
changes once a minute. Changed and new checks run immediately after reload; invalid or
missing configuration stops scheduled checks and shows `config error`. A reload does not
terminate children already running. The worker discards obsolete results and does not save
raw check output or full check state to disk. The status tooltip shows the last update time; an old time
can indicate the worker stopped. Orca limits the tooltip to 256 characters, so long
summaries are shortened there. Check output is still available in the panel.
