import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRateLimitsArgv, parseRateLimits, rateLimitTone } from '../../src/sources/rate-limits.ts';
import type { RateLimitRow } from '../../src/sources/rate-limits.ts';

const now = Date.UTC(2030, 0, 1, 12);
const sample = {
  agent: 'example', limit_id: 'example-limit', window_kind: 'primary',
  used_percent: '82.50', resets_at: '2030-01-01 12:45:00+00:00', plan_type: 'example-plan',
  window_minutes: 300, ts: '2030-01-01 11:55:00+00:00',
};
const row: RateLimitRow = {
  agent: 'example', limitId: 'example-limit', windowKind: 'primary', usedPercent: 82.5,
  resetsAt: now + 45 * 60_000, planType: 'example-plan', windowMinutes: 300, sampledAt: now - 5 * 60_000,
};

test('builds a fixed query selecting the newest sample per limit window with a stable tie-break', () => {
  const [cli, format, json, sql, query, ...rest] = buildRateLimitsArgv('/example/reader');
  assert.deepEqual([cli, format, json, sql, ...rest], ['/example/reader', '--format', 'json', 'sql']);
  assert.ok(query !== undefined);
  assert.match(query, /SELECT DISTINCT ON \(agent, limit_id, window_kind\)\s+agent, limit_id, window_kind, used_percent, resets_at, plan_type, window_minutes, ts\s+FROM ah\.rate_limit_sample\s+WHERE ts >= now\(\) - interval '6 hours'\s+ORDER BY agent, limit_id, window_kind, ts DESC, id DESC/i);
  assert.equal(buildRateLimitsArgv('other-reader')[4], query);
});

test('projects the selected fields, including reader decimals and nullable values', () => {
  assert.deepEqual(parseRateLimits([{ ...sample, ignored: 'not projected' }], now), [row]);
  assert.deepEqual(parseRateLimits([{
    ...sample, limit_id: null, used_percent: null, resets_at: null, plan_type: null, window_minutes: null,
  }], now), [{ ...row, limitId: null, usedPercent: null, resetsAt: null, planType: null, windowMinutes: null }]);
  assert.deepEqual(parseRateLimits([{ ...sample, used_percent: 0 }], now), [{ ...row, usedPercent: 0 }]);
  assert.deepEqual(parseRateLimits([], now), []);
});

test('keeps the six-hour boundary and discards samples older than it', () => {
  const edge = '2030-01-01T06:00:00.000Z';
  assert.deepEqual(parseRateLimits([
    { ...sample, ts: '2030-01-01T05:59:59.999Z' }, { ...sample, ts: edge },
  ], now), [{ ...row, sampledAt: Date.parse(edge) }]);
});

test('rejects malformed output rather than inventing percentages or timestamps', () => {
  for (const raw of [null, {}, [null], [{ ...sample, agent: null }], [{ ...sample, ts: null }],
    [{ ...sample, resets_at: 'invalid' }], [{ ...sample, used_percent: undefined }],
    [{ ...sample, used_percent: '' }], [{ ...sample, used_percent: 'NaN' }], [{ ...sample, used_percent: Infinity }]]) {
    const result = parseRateLimits(raw, now);
    assert.ok('error' in result);
  }
});

test('colours live thresholds inclusively, prioritises danger, and leaves missing or idle usage neutral', () => {
  for (const [usedPercent, warnPercent, running, tone] of [
    [79.99, 80, true, 'neutral'], [80, 80, true, 'warning'], [94.99, 80, true, 'warning'],
    [95, 80, true, 'danger'], [95, 99, true, 'danger'], [99, 80, false, 'neutral'],
    [80, 80, false, 'neutral'], [null, 0, true, 'neutral'], [70, 70, true, 'warning'],
  ] as const) {
    assert.equal(rateLimitTone({ ...row, usedPercent }, warnPercent, running), tone);
  }
});
