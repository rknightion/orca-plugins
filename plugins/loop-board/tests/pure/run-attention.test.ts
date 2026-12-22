import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentRow, RunStatusRow, RunStatusSource, SourceState } from '../../src/protocol.ts';
import { checkoutKey, deriveRunAttention, trackRootSilence, trackRunNeeds } from '../../src/run-attention.ts';
import { parseWorktreePs } from '../../src/sources/agents.ts';

const minute = 60_000;
const hour = 60 * minute;
const deadline = Date.UTC(2030, 0, 1, 12);
const runId = 'run-20300101-1';
const root = (suffix: string, stateStartedAt = deadline - hour, state = 'working'): AgentRow => {
  const rows = parseWorktreePs({ result: { worktrees: [{ worktreeId: 'tree-a', displayName: 'Map', path: '/example/map',
    agents: [{ paneKey: 'pane-a', conversationName: `pi loop ${runId}`, state, stateStartedAt,
      lastAssistantMessage: 'x'.repeat(201) + suffix }],
  }] } }, 'example');
  assert.ok(Array.isArray(rows) && rows[0]);
  return rows[0];
};
const key = checkoutKey(root(''));
const runPayload: NonNullable<RunStatusRow['run']> = {
  id: runId, dir: `/example/map/codex/${runId}`, protocol: 'v5', startedAt: deadline, unattended: false,
  closed: false, needsYou: [], needsYouAt: null, parked: [], closeout: null, lastMergedAt: null,
};
const row: RunStatusRow = { version: 1, checkout: '/example/map', repo: null, run: runPayload };
const source = <T>(rows: T[], at: number, status: SourceState<T>['status'] = 'ok'): SourceState<T> => ({
  rows, status, lastOkAt: at, error: status === 'failing' ? 'unavailable' : null,
  failingSince: status === 'failing' ? at + 1 : null, running: false,
});
const status = (at: number, run: Partial<NonNullable<RunStatusRow['run']>> = {}, state?: SourceState<RunStatusRow>['status']): RunStatusSource => ({
  ...source([{ ...row, run: { ...runPayload, ...run } }], at, state), environment: 'example', workspace: 'Map', path: '/example/map',
});
const model = (agents: SourceState<AgentRow>, runStatus?: RunStatusSource) => ({ agents: { example: agents },
  ...(runStatus ? { runStatus: { [key]: runStatus } } : {}),
});

test('missed wake is agents-only and needs strict grace and state start comparisons', () => {
  const waiting = '\nWAITING: review the map until 2030-01-01T12:00Z';
  const afterGrace = deadline + 10 * minute + 1;
  const agent = root(waiting);
  const check = (at: number, agentRow = agent, observedAt = at, state?: SourceState<AgentRow>['status'], statusRow?: RunStatusSource) =>
    deriveRunAttention(model(source([agentRow], observedAt, state), statusRow), new Map(), {}, at).stalls;
  assert.deepEqual(check(afterGrace - 1), []);
  assert.deepEqual(check(afterGrace, root(waiting, deadline)), []);
  assert.deepEqual(check(afterGrace, root(waiting, deadline + 1)), []);
  assert.deepEqual(check(afterGrace, { ...agent, stateStartedAt: null }), []);
  assert.deepEqual(check(afterGrace, agent, afterGrace - 1), [], 'time passing alone is not a fresh observation');
  assert.deepEqual(check(afterGrace, agent, afterGrace, 'failing'), []);
  assert.deepEqual(check(afterGrace + 36_000, agent, afterGrace), []);
  assert.deepEqual(check(afterGrace, agent, afterGrace, 'ok', status(afterGrace, { closed: true })), []);
  assert.deepEqual(check(afterGrace, agent, afterGrace, 'ok', status(afterGrace, { closed: true, id: 'run-20300101-2' }))
    .map(s => [s.kind, s.tone]), [['missed-wake', 'danger']]);
  const [stall] = check(afterGrace);
  assert.ok(stall);
  assert.equal(stall.kind, 'missed-wake');
  assert.equal(stall.tone, 'danger');
  assert.match(stall.reason, /review the map/);
});

test('no-merge needs a known merge, ages from the later of merge and run start and only for fresh matching open runs', () => {
  const agent = root('');
  const check = (at: number, s: RunStatusSource, agentSource = source([agent], at)) =>
    deriveRunAttention(model(agentSource, s), new Map(), {}, at).stalls.map(row => [row.kind, row.tone]);
  const warn = deadline + 2.5 * hour;
  const stop = deadline + 3 * hour;
  // An unknown merge time, such as a failed lookup, is not evidence of a stall.
  assert.deepEqual(check(warn + 1, status(warn + 1)), []);
  assert.deepEqual(check(stop, status(stop)), []);
  // A merge before the run started is aged from the run start.
  const before = { lastMergedAt: deadline - 48 * hour };
  assert.deepEqual(check(deadline + minute, status(deadline + minute, before)), []);
  assert.deepEqual(check(warn, status(warn, before)), []);
  assert.deepEqual(check(warn + 1, status(warn + 1, before)), [['no-merge', 'warning']]);
  assert.deepEqual(check(stop, status(stop, before)), [['no-merge', 'danger']]);
  // A merge during the run restarts the wait.
  const during = { lastMergedAt: deadline + hour };
  assert.deepEqual(check(warn + hour, status(warn + hour, during)), []);
  assert.deepEqual(check(warn + hour + 1, status(warn + hour + 1, during)), [['no-merge', 'warning']]);
  assert.deepEqual(check(stop + hour, status(stop + hour, during)), [['no-merge', 'danger']]);
  // With no run start, the merge time is the only measure.
  assert.deepEqual(check(stop, status(stop, { ...before, startedAt: null })), [['no-merge', 'danger']]);
  assert.deepEqual(check(stop, status(stop, { startedAt: null })), []);
  assert.deepEqual(check(stop, status(stop, { lastMergedAt: stop - minute })), []);
  assert.deepEqual(check(stop, status(stop, { ...before, closed: true })), []);
  assert.deepEqual(check(stop, status(stop, { ...before, id: 'run-20300101-2' })), []);
  assert.deepEqual(check(stop, status(stop, before, 'failing')), []);
  assert.deepEqual(check(stop, status(stop - 81_000, before)), []);
  assert.deepEqual(check(stop, status(stop, before), source([agent], stop, 'failing')), []);
  assert.deepEqual(check(stop, status(stop, before), source([agent], stop - 36_000)), []);
  assert.deepEqual(check(warn + 1, status(warn, before)), [], 'a wall clock tick does not imply no new merge');
});

test('silent root needs contiguous working observations, including changes past the display excerpt', () => {
  const initial = root('first');
  const started = deadline - 45 * minute;
  let tracked = trackRootSilence([], [initial], null, started);
  for (let at = started + 20_000; at <= deadline; at += 20_000) {
    tracked = trackRootSilence(tracked, [initial], at - 20_000, at);
  }
  const check = (agents: AgentRow[], at: number, s?: RunStatusSource) =>
    deriveRunAttention(model(source(agents, at), s), new Map(), {}, at).stalls.map(row => [row.kind, row.tone]);
  assert.deepEqual(check(tracked, deadline - 1, status(deadline - 1)), []);
  assert.deepEqual(check(tracked, deadline, status(deadline)), [['silent-root', 'warning']]);
  assert.deepEqual(check(tracked, deadline, status(deadline, {}, 'failing')), []);
  assert.deepEqual(check(tracked, deadline, status(deadline, { closed: true })), []);
  assert.deepEqual(check(tracked, deadline), []);
  const changed = root('changed');
  assert.equal(initial.message, changed.message);
  for (const [current, previousAt] of [[changed, deadline], [root('first', deadline), deadline],
    [root('first', initial.stateStartedAt ?? undefined, 'waiting'), deadline], [initial, deadline - 36_000], [initial, null]] as const) {
    const at = deadline + 1;
    assert.deepEqual(check(trackRootSilence(tracked, [current], previousAt, at), at, status(at)), []);
  }
});

test('needs-you rows age from their first poll, track distinct items and drop closed runs', () => {
  const agent = root('');
  const later = deadline + 30 * minute;
  const details = { needsYou: [{ lane: 'build', pr: 12, what: 'Choose the colour' }, { lane: 'build', pr: 12, what: 'Choose the colour' }],
    needsYouAt: deadline - hour, parked: [{ title: 'Review the map' }], unattended: true };
  const first = status(deadline, details);
  const firstRow = first.rows[0];
  assert.ok(firstRow);
  const seen = trackRunNeeds(new Map(), key, firstRow, deadline);
  const check = (at: number, s = status(at, details), times = seen) =>
    deriveRunAttention(model(source([agent], at), s), new Map([[key, times]]), {}, at).needsYou;
  assert.deepEqual(check(deadline, first).map(r => r.kind), ['request', 'request', 'parked', 'unattended']);
  assert.equal(new Set(check(deadline, first).map(r => r.key)).size, 4);
  assert.ok(check(later).every(r => r.tone === 'warning'));
  assert.ok(check(later + 1).every(r => r.firstSeenAt === deadline && r.tone === 'danger'));
  assert.ok(check(later + 1, status(later, details, 'failing')).every(r => r.tone === 'warning'));
  const closed = status(later, { ...details, closed: true });
  assert.deepEqual(check(later, closed), []);
  assert.equal(closed.rows[0]?.run?.closed, true);
  const laterRow = status(later).rows[0];
  assert.ok(laterRow);
  const cleared = trackRunNeeds(seen, key, laterRow, later);
  const newSightings = trackRunNeeds(cleared, key, firstRow, later + 1);
  assert.ok(check(later + 1, status(later + 1, details), newSightings).every(r => r.firstSeenAt === later + 1 && r.tone === 'warning'));
  assert.deepEqual(check(later, status(later, { ...details, id: 'run-20300101-2' })), []);
  assert.deepEqual(check(later, status(later, { unattended: true })), []);
});
