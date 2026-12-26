import assert from 'node:assert/strict';
import { test } from 'node:test';
import { failureFingerprint } from '../../src/acknowledgements.ts';
import { classify, createScheduler, outputTail } from '../../src/checks.ts';
import { deriveStatus } from '../../src/derive.ts';
import type { RunResult } from '../../src/runner.ts';

const check = { okExitCodes: [0, 4], driftExitCodes: [1, 4], driftIfOutputContains: 'needs [work]' };
const base: RunResult = { exitCode: 0, signal: null, stdout: '', stderr: '', durationMs: 0,
  timedOut: false, truncated: false, spawnError: null };

for (const [name, result, expected] of [
  ['ok', {}, 'ok'],
  ['drift code', { exitCode: 1 }, 'drift'],
  ['drift wins over an overlapping ok code', { exitCode: 4 }, 'drift'],
  ['unexpected exit', { exitCode: 2 }, 'error'],
  ['terminated without an exit code', { exitCode: null }, 'error'],
  ['literal stdout match wins over an unexpected exit', { exitCode: 2, stdout: 'report needs [work] now' }, 'drift'],
  ['stderr does not count as a match', { stderr: 'needs [work]' }, 'ok'],
  ['timeout beats drift', { timedOut: true, stdout: 'needs [work]' }, 'error'],
  ['spawn failure beats drift', { spawnError: 'failed', exitCode: 1 }, 'error'],
  ['signal beats a drift output match', { exitCode: null, signal: 'SIGTERM', stdout: 'needs [work]' }, 'error'],
  ['truncation does not change the result', { truncated: true }, 'ok'],
] as const) {
  test(name, () => assert.equal(classify({ ...base, ...result }, check), expected));
}

test('keeps the last 20 lines in stdout then stderr order and caps UTF-8 bytes', () => {
  const stdout = `${Array.from({ length: 21 }, (_, i) => `line ${i}`).join('\n')}\n`;
  const { outputTail: tail, truncated } = outputTail({ stdout, stderr: 'warning\n' });
  assert.equal(truncated, true);
  assert.equal(tail.split('\n').length, 20);
  assert.ok(tail.startsWith('line 2\n'));
  assert.ok(tail.endsWith('\nwarning'));
  assert.deepEqual(outputTail({ stdout: 'ok', stderr: 'warning' }), { outputTail: 'ok\nwarning', truncated: false });
  const { outputTail: unicodeTail } = outputTail({ stdout: '✓'.repeat(2000), stderr: '' });
  assert.equal(unicodeTail, '✓'.repeat(1365));
  assert.ok(Buffer.byteLength(unicodeTail) <= 4096);
});

test('publishes bounded failure causes and marks truncated output', { timeout: 5000 }, async t => {
  const checks = [
    { id: 'timeout', argv: ['/bin/sh', '-c', 'while :; do :; done'], timeoutSeconds: 0.025 },
    { id: 'spawn', argv: ['/nonexistent/drift-light-check'], timeoutSeconds: 2 },
    { id: 'signal', argv: ['/bin/sh', '-c', 'kill -TERM "$$"'], timeoutSeconds: 2 },
    { id: 'capture-cap', argv: [process.execPath, '-e', "process.stdout.write('x'.repeat(1024 * 1024 + 1))"], timeoutSeconds: 3 },
    { id: 'tail-cap', argv: [process.execPath, '-e', "process.stdout.write('x'.repeat(4097))"], timeoutSeconds: 3 },
  ].map(config => ({ ...check, ...config, label: config.id, everyMinutes: 5 }));
  let markDone!: () => void;
  const done = new Promise<void>(resolve => { markDone = resolve; });
  let count = 0;
  const scheduler = createScheduler(() => {}, () => {}, () => { if (++count === checks.length) markDone(); });
  t.after(() => scheduler.clear());
  scheduler.replace({ orcaCli: 'orca', concurrency: 4, checks }, false);
  await done;

  const states = scheduler.states();
  const failures = states.slice(0, 3);
  assert.deepEqual(failures.map(row => [row.result, row.exitCode, row.outputTail]),
    Array.from({ length: 3 }, () => ['error', null, '']));
  assert.deepEqual(failures.map(row => 'cause' in row ? row.cause : undefined), ['timeout', 'spawn-failure', 'signal']);
  assert.equal(new Set(failures.map(failureFingerprint)).size, 3);
  assert.ok(failures.every(row => !('spawnError' in row) && !('signal' in row)));
  assert.deepEqual(states.map(row => 'truncated' in row ? row.truncated : undefined), [false, false, false, true, true]);
  const { tooltip } = deriveStatus(states, null, Date.now());
  assert.match(tooltip, /timeout: Timed out\nspawn: Could not start\nsignal: Stopped by a signal/);
  assert.match(tooltip, /capture-cap: Output truncated\ntail-cap: Output truncated/);
});
