# Loop: orca-plugins
tier: guarded
gate: just check
ci-required: ci-success
landing: pr
tracker: none
guarded-paths: bin/leak-scan, bin/leak-terms-hash, bin/test_leak_scan.py, hooks/*, leak-patterns.public.txt, leak-scan.repo, leak-scan.binary-allow, .github/workflows/*, justfile, LOOP.md, AGENTS.md, package.json, package-lock.json, scripts/fetch-orca-resources.mjs

## Before landing

The root runs `just validate` on the server host. The Orca kit and type-check jobs must pass
on the pull request head as part of `ci-success`.
