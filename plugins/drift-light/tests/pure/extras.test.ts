import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateConfig } from '../../src/config.ts';
import { groupChecks } from '../../src/groups.ts';
import { appendHistory, restoreHistory } from '../../src/history.ts';
import type { HistoryRow } from '../../src/protocol.ts';

const check = { id: 'pins', label: 'Pins', argv: ['true'] };
const config = (extra: object) => validateConfig({ orcaCli: 'orca', checks: [{ ...check, ...extra }] });

test('validates optional display fields without coercing or altering literal text', () => {
  for (const fix of ['', 'x'.repeat(300), '🧪'.repeat(300), 'printf "$HOME";\ntrue']) {
    const parsed = config({ group: 'Build hosts', fix });
    assert.ok(!('error' in parsed));
    const parsedCheck = parsed.checks[0];
    assert.ok(parsedCheck);
    assert.equal(parsedCheck.fix, fix);
    assert.equal(parsedCheck.group, 'Build hosts');
  }
  for (const fix of ['x'.repeat(301), '🧪'.repeat(301), ['true'], 1, null]) {
    assert.match((config({ fix }) as { error: string }).error, /^\$\.checks\[0\]\.fix:/);
  }
  assert.match((config({ group: 3 }) as { error: string }).error, /^\$\.checks\[0\]\.group:/);
  assert.deepEqual(config({ fixes: 'true' }), { error: '$.checks[0].fixes: unknown key' });
  assert.ok(!('error' in config({})));
});

test('groups in first occurrence order, preserving positions within groups and moving ungrouped last', () => {
  const checks = [
    { id: 'u1' }, { id: 'z1', group: 'Zebra' }, { id: 'a1', group: 'Ant' },
    { id: 'z2', group: 'Zebra' }, { id: 'u2' }, { id: 'a2', group: 'Ant' },
  ];
  assert.deepEqual([...groupChecks(checks)].map(([group, rows]) => [group, rows.map(row => row.id)]), [
    ['Zebra', ['z1', 'z2']], ['Ant', ['a1', 'a2']], [undefined, ['u1', 'u2']],
  ]);
});

test('restores only valid result/time rows and keeps the newest 24 in completion order', () => {
  const rows: HistoryRow[] = Array.from({ length: 26 }, (_, i) => ({ result: 'ok', at: 100 + i }));
  const entries = restoreHistory([
    { id: 'pins', rows: [...rows, { result: 'drift', at: 90 }, { result: 'error', at: 90, outputTail: 'sample' },
      { result: 'never-run', at: 91 }, { result: 'ok', at: -1 }, { result: 'ok', at: '126' }, null] },
    { id: 'other', rows: [{ result: 'ok', at: 3 }] },
    { id: 'bad', rows: 'not a history' },
  ]);
  const prior = [...rows.slice(4), { result: 'drift', at: 90 }, { result: 'error', at: 90 }];
  assert.deepEqual([...entries], [['pins', prior], ['other', [{ result: 'ok', at: 3 }]]]);
  const last: HistoryRow = { result: 'error', at: 90 };
  const pins = entries.get('pins');
  assert.ok(pins);
  assert.deepEqual(appendHistory(pins, last), [...prior.slice(1), last]);
  assert.deepEqual(entries.get('pins'), prior); // Earlier publications are not mutated.
});
