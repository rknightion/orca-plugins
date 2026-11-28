import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCostsArgv, parseCosts, pricedCostFor } from '../../src/sources/costs.ts';

const workspace = '/work/example';

function parseRows(raw: unknown) {
  const result = parseCosts(raw);
  assert.ok(Array.isArray(result));
  return result;
}

test('costs use the configured executable and the fixed reader command', () => {
  assert.deepEqual(buildCostsArgv('/tools/local bin/agent-history'), [
    '/tools/local bin/agent-history', '--format', 'json', 'ps', '--all',
  ]);
});

test('parseCosts projects only cwd, price and activity and accepts zero', () => {
  assert.deepEqual(parseCosts([{
    cwd: workspace, priced_cost_usd: 0, last_event_at: '2026-01-02T03:04:05.123+01:00',
    title: 'Not part of the cost row', last_human_prompt: 'Synthetic prompt', session_id: 17,
  }]), [{ cwd: workspace, pricedCostUsd: 0, lastEventAt: Date.UTC(2026, 0, 2, 2, 4, 5, 123) }]);
});

test('parseCosts accepts an empty array and handles null or absent fields', () => {
  assert.deepEqual(parseCosts([]), []);
  assert.deepEqual(parseCosts([
    { cwd: workspace, priced_cost_usd: null, last_event_at: null },
    { cwd: '/work/other' },
    { cwd: null, priced_cost_usd: 2 },
    { priced_cost_usd: 3 },
  ]), [
    { cwd: workspace, pricedCostUsd: null, lastEventAt: null },
    { cwd: '/work/other', pricedCostUsd: null, lastEventAt: null },
  ]);
});

test('parseCosts rejects malformed output without echoing upstream data', () => {
  for (const [raw, path] of [
    [null, '$'], [{ rows: [] }, '$'], ['[]', '$'],
    [[null], '$[0]'], [[{ cwd: 42 }], '$[0].cwd'],
    [[{ cwd: workspace, priced_cost_usd: 'not for display' }], '$[0].priced_cost_usd'],
    [[{ cwd: workspace, priced_cost_usd: Infinity }], '$[0].priced_cost_usd'],
    [[{ cwd: workspace, last_event_at: 'not for display' }], '$[0].last_event_at'],
  ] as const) {
    const result = parseCosts(raw);
    assert.ok('error' in result);
    assert.ok(result.error.startsWith(`${path}: `), result.error);
    assert.doesNotMatch(result.error, /not for display/);
  }
});

test('pricedCostFor selects the most recently active exact cwd in either input order', () => {
  const rows = parseRows([
    { cwd: workspace, priced_cost_usd: 99 },
    { cwd: workspace, priced_cost_usd: 7, last_event_at: '2026-01-02T03:20:00Z' },
    { cwd: workspace, priced_cost_usd: 2, last_event_at: '2026-01-02T04:10:00+01:00' },
    { cwd: `${workspace}/`, priced_cost_usd: 20, last_event_at: '2026-01-02T05:00:00Z' },
    { cwd: `${workspace}-lane`, priced_cost_usd: 30, last_event_at: '2026-01-02T06:00:00Z' },
  ]);
  assert.equal(pricedCostFor(rows, workspace), 7);
  assert.equal(pricedCostFor([...rows].reverse(), workspace), 7);
  assert.equal(pricedCostFor(rows, '/WORK/example'), null);
  assert.equal(pricedCostFor(rows, undefined), null);
});

test('pricedCostFor keeps the selected session price even when it is null or zero', () => {
  const rows = parseRows([
    { cwd: workspace, priced_cost_usd: 7, last_event_at: '2026-01-02T03:10:00Z' },
    { cwd: workspace, priced_cost_usd: null, last_event_at: '2026-01-02T03:20:00Z' },
    { cwd: '/work/other', priced_cost_usd: 0 },
  ]);
  assert.equal(pricedCostFor(rows, workspace), null);
  assert.equal(pricedCostFor(rows, '/work/other'), 0);
});
