import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mockHost, mount } from 'orca/testing';
import { RateLimits } from '../../src/panel-rate-limits.tsx';
import type { RateLimitRow } from '../../src/sources/rate-limits.ts';

const now = Date.UTC(2030, 0, 1, 12);
const hour = 3_600_000;
const row: RateLimitRow = {
  agent: 'example', limitId: 'example-limit', windowKind: 'primary', usedPercent: 80,
  resetsAt: now + hour + 120_000, planType: 'example-plan', windowMinutes: 300, sampledAt: now - hour,
};

test('draws usage and reset time, omits bars for missing values, and drops cached rows as they age', async () => {
  const rows: RateLimitRow[] = [
    row,
    { ...row, windowKind: 'secondary', usedPercent: 95, resetsAt: now },
    { ...row, limitId: null, windowKind: 'credits', usedPercent: null, resetsAt: null, planType: null, windowMinutes: null },
    { ...row, limitId: 'expired-example', sampledAt: now - 6 * hour - 1 },
    { ...row, limitId: 'boundary-example', sampledAt: now - 6 * hour, usedPercent: 0 },
  ];
  const host = mockHost({});
  let displayNow = now;
  const panel = await mount(() => <RateLimits rows={rows} now={displayNow} warnPercent={80} loopRunning />, { host });
  try {
    assert.deepEqual(panel.findAll({ type: 'Progress' }).map(bar => bar.props.value), [80, 95, 0]);
    assert.equal(panel.find({ type: 'Badge', text: '80%' })?.props.tone, 'warning');
    assert.equal(panel.find({ type: 'Badge', text: '95%' })?.props.tone, 'danger');
    assert.ok(panel.find({ text: 'Resets in 1h 2m' }));
    assert.ok(panel.find({ text: 'Reset time passed' }));
    assert.ok(panel.find({ text: 'Usage unavailable' }));
    assert.ok(panel.find({ text: 'Reset time unavailable' }));
    assert.equal(panel.find({ text: /expired-example/ }), null);
    assert.ok(panel.find({ text: /boundary-example/ }));

    displayNow++;
    await panel.rerender();
    assert.equal(panel.find({ text: /boundary-example/ }), null);
    assert.deepEqual(panel.errors, []);
    assert.deepEqual(panel.warnings, []);
    assert.deepEqual(panel.refusals, []);
    assert.deepEqual(host.calls, []);
  } finally {
    await panel.unmount();
  }
});

test('shows high usage without warning colour while loops are idle', async () => {
  const panel = await mount(() => <RateLimits rows={[{ ...row, usedPercent: 95 }]} now={now} warnPercent={80} loopRunning={false} />);
  try {
    assert.equal(panel.find({ type: 'Badge', text: '95%' })?.props.tone, 'neutral');
    assert.deepEqual(panel.errors, []);
    assert.deepEqual(panel.warnings, []);
  } finally {
    await panel.unmount();
  }
});
