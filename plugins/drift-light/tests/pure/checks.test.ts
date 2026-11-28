import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classify, outputTail } from '../../src/checks.ts';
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
  ['truncation does not change the result', { truncated: true }, 'ok'],
] as const) {
  test(name, () => assert.equal(classify({ ...base, ...result }, check), expected));
}

test('keeps the last 20 lines in stdout then stderr order and caps UTF-8 bytes', () => {
  const stdout = Array.from({ length: 21 }, (_, i) => `line ${i}`).join('\n') + '\n';
  const tail = outputTail({ stdout, stderr: 'warning\n' });
  assert.equal(tail.split('\n').length, 20);
  assert.ok(tail.startsWith('line 2\n'));
  assert.ok(tail.endsWith('\nwarning'));
  assert.equal(outputTail({ stdout: 'ok', stderr: 'warning' }), 'ok\nwarning');
  const unicodeTail = outputTail({ stdout: '✓'.repeat(2000), stderr: '' });
  assert.equal(unicodeTail, '✓'.repeat(1365));
  assert.ok(Buffer.byteLength(unicodeTail) <= 4096);
});
