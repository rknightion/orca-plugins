import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseLoops } from '../../src/sources/loops.ts';

const good = () => JSON.parse(readFileSync(new URL('../../fixtures/loops.good.json', import.meta.url), 'utf8'));
const now = Date.parse('2025-01-02T00:00:00Z');

test('sorts running before recent runs and newest launch first, filtering by finish time', () => {
  const rows = parseLoops(good(), now);
  assert.ok(Array.isArray(rows));
  assert.deepEqual(rows.map((row) => row.id), [4, 3, 5, 1]);
  assert.equal(rows[0]?.launchedAt, Date.parse('2025-01-01T19:00:00Z'));
  assert.equal(rows[2]?.wallSeconds, 50.5);
  assert.deepEqual(rows[3], {
    id: 1, status: 'finished', repo: 'example/atlas', launchedAt: Date.parse('2025-01-01T11:00:00Z'),
    wallSeconds: 3600, lanes: 3, commits: 2, toolErrors: 1,
  });
});

test('accepts an empty list and reports the first malformed field by path', () => {
  assert.deepEqual(parseLoops([], now), []);
  assert.deepEqual(parseLoops({ rows: [] }, now), { error: '$: expected array' });
  for (const [key, value] of [['status', 'maybe'], ['launch_ts', '2025-01-01T11:00:00'], ['wall_s', -1], ['commits', null]]) {
    const json = good();
    json[1][String(key)] = value;
    assert.match((parseLoops(json, now) as { error: string }).error, new RegExp(`^\\$\\[1\\]\\.${key}:`));
  }
});
