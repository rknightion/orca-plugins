import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deriveStatus } from '../../src/derive.ts';
import type { CheckState } from '../../src/protocol.ts';

const now = new Date(2020, 0, 1, 14, 2).getTime();

test('reports no checks as neutral unless the config has an error', () => {
  assert.deepEqual(deriveStatus([], 'missing file', now), {
    text: 'config error', tone: 'danger', tooltip: 'missing file\nupdated 14:02',
  });
  assert.deepEqual(deriveStatus([], null, now), {
    text: 'no checks', tone: 'neutral', tooltip: 'No checks configured\nupdated 14:02',
  }, 'an empty valid configuration must show a neutral status');
});

test('only acknowledged drift and errors count as OK', () => {
  const drift = {
    id: 'files', label: 'Files', result: 'drift', running: true, lastRunAt: now,
    durationMs: 20, exitCode: 1, cause: null, truncated: false, outputTail: 'Different', acknowledged: true,
  } as const;
  const error = { ...drift, id: 'health', label: 'Health', result: 'error' } as const;
  assert.equal(deriveStatus([drift, error], null, now).tone, 'success');
  const unacknowledged = { ...error, acknowledged: false };
  const neverRun = { ...error, result: 'never-run' } as const;
  assert.equal(deriveStatus([drift, unacknowledged], null, now).text, 'drift ?1');
  assert.equal(deriveStatus([drift, neverRun], null, now).tone, 'neutral');
  assert.equal(deriveStatus([drift, error], 'missing file', now).tone, 'danger');
});
for (const [text, tone, results, error] of [
  ['config error', 'danger', ['ok'], 'missing file'],
  ['drift ok', 'success', ['ok', 'ok'], null],
  ['drift …', 'neutral', ['never-run', 'ok'], null],
  ['drift 1', 'warning', ['drift', 'never-run'], null],
  ['drift ?2', 'warning', ['error', 'error'], null],
  ['drift 1 ?1', 'warning', ['drift', 'error', 'ok'], null],
] as const) {
  test(`${text} has ${tone} tone and a timestamp`, () => {
    const checks: CheckState[] = results.map((result, i) => ({
      id: String(i), label: `Sample ${i}`, result, running: false, lastRunAt: null,
      durationMs: null, exitCode: null, cause: null, truncated: false,
      outputTail: result === 'never-run' ? '' : 'First line\nSecond line',
    }));
    const status = deriveStatus(checks, error, now);
    assert.equal(status.text, text);
    assert.equal(status.tone, tone);
    assert.ok(status.tooltip.endsWith('updated 14:02'));
    assert.ok(!status.tooltip.includes('Second line'));
    if (error) assert.ok(status.tooltip.includes(error));
    else for (const check of checks) {
      assert.equal(status.tooltip.includes(check.label), check.result !== 'ok');
      if (check.result === 'error' || check.result === 'drift') {
        assert.ok(status.tooltip.includes(`${check.label}: First line`));
      }
    }
  });
}
