set shell := ["bash", "-euo", "pipefail", "-c"]

default:
    @just --list

# Install the locked development tools and the leak-gate hooks
setup:
    npm ci
    just hooks

# Run the pure TypeScript tests
[group('check')]
test:
    #!/usr/bin/env bash
    set -euo pipefail
    shopt -s globstar nullglob
    files=(plugins/*/tests/pure/**/*.test.ts)
    if ((${#files[@]} == 0)); then echo 'test: no pure tests yet'; exit 0; fi
    node --test --experimental-strip-types "plugins/*/tests/pure/**/*.test.ts"

# Run the Orca kit tests against an installed or extracted register module
[group('check')]
test-kit:
    #!/usr/bin/env bash
    set -euo pipefail
    shopt -s globstar nullglob
    files=(plugins/*/tests/kit/**/*.test.ts*)
    if ((${#files[@]} == 0)); then echo 'test-kit: no kit tests yet'; exit 0; fi
    resources=${ORCA_PLUGIN_RESOURCES:-/opt/Orca/resources/app.asar.unpacked/resources/plugins/declarative}
    node --test --experimental-strip-types --import "$(cd "$resources" && pwd -P)/orca-test-register.mjs" 'plugins/*/tests/kit/**/*.test.ts*'

# Lint TypeScript and JavaScript files with Biome
[group('check')]
lint:
    npx --no-install biome ci --error-on-warnings .

# Detect unused files, exports and dependencies with Knip
[group('check')]
knip:
    npx --no-install knip --treat-config-hints-as-errors

# Type-check plugins with generated Orca declarations
[group('check')]
typecheck:
    #!/usr/bin/env bash
    set -euo pipefail
    for plugin in plugins/*/; do
      if [[ -f "${plugin}tsconfig.json" && -d "${plugin}.orca/types" ]]; then npx --no-install tsc --noEmit -p "$plugin"; fi
    done

# Validate plugin manifests with the Orca CLI
[group('check')]
validate:
    #!/usr/bin/env bash
    set -euo pipefail
    for plugin in plugins/*/; do
      if [[ -f "${plugin}orca-plugin.json" ]]; then orca plugin validate "$plugin" --json; fi
    done

# Run the portable gate and every available Orca check
[group('check')]
check: test lint knip leak
    #!/usr/bin/env bash
    set -euo pipefail
    resources=${ORCA_PLUGIN_RESOURCES:-/opt/Orca/resources/app.asar.unpacked/resources/plugins/declarative}
    if [[ -f "$resources/orca-test-register.mjs" ]]; then just test-kit; else echo 'skip test-kit: Orca resources unavailable'; fi
    if command -v orca >/dev/null; then just validate; else echo 'skip validate: Orca CLI unavailable'; fi
    missing=0
    for plugin in plugins/*/; do
      if [[ -f "${plugin}tsconfig.json" && ! -d "${plugin}.orca/types" ]]; then missing=1; fi
    done
    if ((missing == 0)); then just typecheck; else echo 'skip typecheck: missing Orca declarations'; fi

# Install the leak-gate git hooks from hooks/
[group('dev')]
hooks:
    #!/usr/bin/env bash
    set -euo pipefail
    if [ -n "$(git config --get core.hooksPath || true)" ]; then echo "core.hooksPath is set; unset it" >&2; exit 1; fi
    dir="$(git rev-parse --git-path hooks)"
    mkdir -p "$dir"
    for hook in pre-commit commit-msg pre-push; do install -m 0755 "hooks/$hook" "$dir/$hook"; done

# Scan the tree and every reachable commit for forbidden terms; verify the installed hooks
[group('check')]
leak:
    #!/usr/bin/env bash
    set -euo pipefail
    if [ -n "$(git config --get core.hooksPath || true)" ]; then echo "core.hooksPath is set; unset it" >&2; exit 1; fi
    dir="$(git rev-parse --git-path hooks)"
    for hook in pre-commit commit-msg pre-push; do
      cmp -s "hooks/$hook" "$dir/$hook" && [ -x "$dir/$hook" ] || { echo "hook $hook is missing or differs from hooks/$hook; run just setup" >&2; exit 1; }
    done
    # CI sets LEAK_SCAN_PUBLIC_ONLY=1 for fork pull requests, which get no secrets; the scan says so.
    flag=()
    if [ "${LEAK_SCAN_PUBLIC_ONLY:-}" = "1" ]; then flag=(--public-only); fi
    python3 bin/test_leak_scan.py
    python3 bin/leak-scan --path . ${flag[@]+"${flag[@]}"}
    python3 bin/leak-scan --history ${flag[@]+"${flag[@]}"}
