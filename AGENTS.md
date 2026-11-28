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

## Testing

Pure tests belong in `plugins/<id>/tests/pure/` and run with `just test`. Orca kit tests
belong in `plugins/<id>/tests/kit/` and run with `just test-kit`, using the Orca kit register
module. `just typecheck` uses generated Orca declarations and `just validate` validates each
manifest with the Orca CLI. Hosted kit and type-check coverage is pending the resource spike.
