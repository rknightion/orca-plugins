# Loop: orca-plugins
tier: guarded
gate: just check
ci-required: ci-success
landing: pr
tracker: none
guarded-paths: bin/leak-scan, bin/leak-terms-hash, bin/test_leak_scan.py, hooks/*, leak-patterns.public.txt, leak-scan.repo, leak-scan.binary-allow, .github/workflows/*, justfile, LOOP.md, AGENTS.md, package.json, package-lock.json

## Before landing

The root runs `just validate` on the server host. Hosted kit and type-check coverage is
pending the resource spike.
