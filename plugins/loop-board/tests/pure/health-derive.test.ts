import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deriveStatus } from '../../src/derive.ts';
import type { BoardModel } from '../../src/protocol.ts';

const now = Date.UTC(2030, 0, 1);
const empty: Omit<BoardModel, 'status'> = { now, configError: null, agents: {}, loops: null, pulls: null, pullsTotal: null };
const ok = { status: 'ok', lastOkAt: now, running: false, error: null, failingSince: null } as const;

for (const [usedPercent, loopRunning, age, want] of [
  [79, true, 0, 'neutral'], [80, true, 0, 'warning'], [95, true, 0, 'danger'],
  [95, false, 0, 'neutral'], [95, true, 6 * 3_600_000 + 1, 'neutral'],
] as const) {
  test(`board tone ${want} for ${usedPercent}% usage, live=${loopRunning}, age=${age}`, () => {
    const rateLimits: BoardModel['rateLimits'] = { ...ok, warnPercent: 80, loopRunning, rows: [{
      agent: 'example', limitId: null, windowKind: 'primary', usedPercent, resetsAt: null, planType: null,
      windowMinutes: null, sampledAt: now - age,
    }] };
    const status = deriveStatus({ ...empty, rateLimits }, null, now);
    assert.equal(status.tone, want);
    assert.equal(status.text.includes('rate limit'), want !== 'neutral');
  });
}

test('default branch failures lead the tooltip and pending is ignored', () => {
  const row = { repo: 'example/atlas', name: 'trunk', oid: 'abcd', committedAt: now };
  for (const state of ['FAILURE', 'ERROR', 'PENDING'] as const) {
    const status = deriveStatus({ ...empty, defaultBranches: { ...ok, rows: [{ ...row, state }] } }, null, now);
    assert.equal(status.tone, state === 'PENDING' ? 'neutral' : 'danger');
    assert.equal(status.tooltip.startsWith('main red: example/atlas\n'), state !== 'PENDING');
  }
});
