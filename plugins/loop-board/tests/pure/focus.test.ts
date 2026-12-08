import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildFocusArgv, parseFocusResult } from '../../src/focus.ts';
import type { AgentRow } from '../../src/protocol.ts';
import { run, type RunResult } from '../../src/runner.ts';
import { parseWorktreePs } from '../../src/sources/agents.ts';

function agent(environment = 'sample environment'): AgentRow {
  const rows = parseWorktreePs({ result: { worktrees: [{
    worktreeId: 'tree-a', displayName: 'Map editor',
    agents: [{ paneKey: 'pane-a', address: 'term_sample-1', state: 'working' }],
  }] } }, environment);
  assert.ok(Array.isArray(rows) && rows[0]);
  return rows[0];
}

test('uses the terminal address and environment from the selected agent, not its key', () => {
  assert.deepEqual(buildFocusArgv('/example/bin/orca cli', agent()), [
    '/example/bin/orca cli', 'terminal', 'switch', '--terminal', 'term_sample-1',
    '--environment', 'sample environment', '--json',
  ]);
});

test('refuses unknown agents and agents without a routable address', () => {
  assert.deepEqual(buildFocusArgv('orca', undefined), { error: 'unknown agent' });
  for (const address of [undefined, 'pane-a', 'term_', 'term_sample\n', 'term_sample --json']) {
    const base = agent();
    const { address: _, ...withoutAddress } = base;
    assert.deepEqual(buildFocusArgv('orca', address === undefined ? withoutAddress : { ...base, address }), { error: 'agent has no terminal address' });
  }
});

test('reads the real runner streams and the CLI focus envelope from a fake CLI', { timeout: 10_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'board-focus-test-'));
  const command = join(directory, 'fake orca');
  try {
    writeFileSync(command, `#!/usr/bin/env node
const [area, action, terminalFlag, handle, envFlag, environment, json, ...rest] = process.argv.slice(2);
if (area !== 'terminal' || action !== 'switch' || terminalFlag !== '--terminal' || handle !== 'term_sample-1'
  || envFlag !== '--environment' || json !== '--json' || rest.length) process.exit(99);
if (environment === 'stale terminal') {
  process.stderr.write('Untrusted stderr\\nMore detail');
  console.log(JSON.stringify({ id: 'local', ok: false, error: {
    code: 'terminal_handle_stale', message: 'Untrusted message\\nMore detail',
  } }));
  process.exitCode = 1;
} else {
  console.log(JSON.stringify({ id: 'local', ok: true, result: {
    focus: { handle, tabId: 'tab-a', navigated: environment === 'sample environment' },
  } }));
}
`, { mode: 0o700 });

    for (const [environment, expected] of [
      ['sample environment', { ok: true }],
      ['navigation skipped', { ok: false, error: 'terminal navigation was skipped or superseded' }],
      ['stale terminal', { ok: false, error: 'command exited 1' }],
    ] as const) {
      const argv = buildFocusArgv(command, agent(environment));
      assert.ok(Array.isArray(argv));
      assert.deepEqual(parseFocusResult(await run(argv, { timeoutMs: 2_000 })), expected);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const finished: RunResult = {
  exitCode: 0, signal: null, stdout: '{"ok":true,"result":{"focus":{"navigated":true}}}', stderr: '',
  durationMs: 0, timedOut: false, truncated: false, spawnError: null,
};

test('reports command failures without displaying untrusted command text', () => {
  const cases: [Partial<RunResult>, string][] = [
    [{ timedOut: true }, 'command timed out'],
    [{ spawnError: 'Untrusted spawn detail\n\u001b[31m' }, 'cannot start command'],
    [{ signal: 'SIGTERM', exitCode: null }, 'command terminated by a signal'],
    [{ exitCode: null }, 'command exited without a status'],
    [{ exitCode: 3 }, 'command exited 3'],
    [{ truncated: true }, 'command output exceeded the limit'],
  ];
  for (const [failure, error] of cases) {
    assert.deepEqual(parseFocusResult({ ...finished, stderr: 'Untrusted stderr\nMore detail', ...failure }),
      { ok: false, error });
  }
});

test('requires explicit navigation confirmation in a successful JSON reply', () => {
  for (const stdout of ['', 'not JSON', 'null', '{}', '{"ok":true,"result":{"focus":{}}}',
    '{"ok":true,"result":{"navigated":true}}', '{"ok":true,"result":{"focus":{"navigated":"true"}}}',
  ]) {
    assert.deepEqual(parseFocusResult({ ...finished, stdout }), { ok: false, error: 'invalid terminal switch reply' });
  }
  assert.deepEqual(parseFocusResult({ ...finished, stdout: JSON.stringify({
    ok: false, error: { message: 'Untrusted detail\nMore detail' }, result: { focus: { navigated: true } },
  }) }), { ok: false, error: 'Orca rejected the terminal switch' });
});
