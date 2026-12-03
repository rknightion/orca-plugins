# Orca plugins

## Task interface

`just check` is the gate before every commit. Develop on Node 24. Include explicit `.ts`
or `.tsx` extensions on all relative imports for Node's type stripping and the Orca loader.
Pure modules use type-only imports from Orca.

Public pull requests use `Task: none, <reason>` and never include a private issue number.

## Leak gate

- `bin/leak-scan` runs from the git hooks in `hooks/` (installed by `just setup`), in
  `just check` and in CI. Never commit with `--no-verify` or set `core.hooksPath`.
- The scanner, hash helper, scanner tests, hooks and public patterns are shared verbatim with
  agent-history and loop-pi. Change them there first, then copy them here unchanged.
- The public patterns hold generic shapes only. The private term list lives outside the
  repository. Never commit private names, hosts, addresses, home paths, repositories, account
  data, credential paths, transcripts, real command output or screenshots. Binary files are
  not allowed.
- Fixtures are synthetic and hand-written, including names, paths and messages. Keep
  per-machine configuration outside this repository. The same rules apply to commit
  metadata, pull requests and issues.

## Python tooling exception

The only Python files are the shared copies of `bin/leak-scan`, `bin/leak-terms-hash` and
`bin/test_leak_scan.py`. There is no repository-owned Python to put under a uv lock or to
check with Ruff and ty. Keep the shared files and hooks unchanged here, and keep the
scanner tests and scans in `just leak` and CI.

The shared hooks prefer Python 3.15 and keep their upstream fallback for hosts without it.
They invoke the interpreter directly. Do not change them to `uv run`, which can select the
project in the hook's working directory. Revisit this exception when the shared hooks
require Python 3.15 or this repository adds its own Python utility.

## Testing

Pure tests belong in `plugins/<id>/tests/pure/` and run with `just test`. Orca kit tests
belong in `plugins/<id>/tests/kit/` and run with `just test-kit`, using the Orca kit register
module. `just typecheck` uses generated Orca declarations and `just validate` validates each
manifest with the Orca CLI.

CI runs kit tests and type checks with resources from a pinned Orca Linux release. To use the
same resources locally, run `npm ci` and `node scripts/fetch-orca-resources.mjs` with Node 24,
`ar` and an xz-capable `tar`. The script verifies the AMD64 package against both published
checksums, even on a cache hit. It does not install or run Orca. It replaces the generated
`.orca/resources/` kit and writes each plugin's `.orca/types/`.

The archive cache is kept outside the worktree so the leak scan does not find it. It defaults
to `orca-plugins` under `$XDG_CACHE_HOME` (or `~/.cache`). Set `ORCA_RESOURCE_CACHE` to use a
different directory outside the worktree. If a cached package fails verification, delete it
from that directory and rerun.

Run `ORCA_PLUGIN_RESOURCES=.orca/resources just test-kit` and `just typecheck`. In each plugin's
`tsconfig.json`, extend the repository base config first and the generated Orca config second
so Orca's JSX settings take precedence.
