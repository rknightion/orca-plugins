import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deriveStatus, trackNeedsInput } from '../../src/derive.ts';
import type { AgentRow, BoardModel, PullRow, SourceState, SubagentRow } from '../../src/protocol.ts';

const now = Date.parse('2026-01-01T12:00:00');
const config = { blockedAfterSeconds: 60 };

function agent(overrides: Partial<AgentRow> = {}): AgentRow {
  return {
    key: 'demo|tree|pane', environment: 'demo', workspace: 'Workshop', repo: null, branch: null,
    agentType: null, state: 'working', mainState: 'done', stateStartedAt: null,
    conversationName: null, message: null, subagents: [], needsInput: false, needsInputSince: null,
    ...overrides,
  };
}

function lane(overrides: Partial<SubagentRow> = {}): SubagentRow {
  return {
    key: 'demo|tree|pane|lane', id: 'lane', description: 'Sort the tiles', agentType: null,
    state: 'blocked', startedAt: 0, ...overrides,
  };
}

function pull(overrides: Partial<PullRow> = {}): PullRow {
  return {
    number: 17, repo: 'example-org/example-repo', title: 'Adjust spacing',
    url: 'https://github.com/example-org/example-repo/pull/17', isDraft: false, autoMerge: false,
    headOid: 'head-17', cls: 'pending', overdue: false, greenForMinutes: null, ...overrides,
  };
}

function source<T>(rows: T[], overrides: Partial<SourceState<T>> = {}): SourceState<T> {
  return { status: 'ok', rows, lastOkAt: now, failingSince: null, error: null, running: false, ...overrides };
}

type Snapshot = Omit<BoardModel, 'status'>;

function status(model: Partial<Snapshot> = {}, at = now) {
  return deriveStatus({ agents: {}, loops: null, pulls: null, pullsTotal: null, configError: null, now: at, ...model }, config, at);
}

test('neutral is idle without work or actionable pulls; main state is display only', () => {
  assert.deepEqual(status({ pulls: source([
    pull(), pull({ cls: 'ready', autoMerge: true }), pull({ cls: 'awaiting-review' }),
    pull({ cls: 'failing', isDraft: true }), pull({ cls: 'awaiting-review', overdue: true, isDraft: true }),
  ]) }), { tone: 'neutral', text: 'idle', tooltip: 'updated 12:00' });
  assert.deepEqual(status({ agents: { demo: source([agent({ mainState: 'waiting' })]) } }), {
    tone: 'neutral', text: '1 working', tooltip: 'updated 12:00',
  });
});

test('a working root with a blocked lane counts both, turning red exactly at dwell threshold', () => {
  const rows = trackNeedsInput([], [agent({ subagents: [lane()] }), agent({ key: 'demo|tree|other' })], now);
  const model = { agents: { demo: source(rows) } };
  assert.deepEqual(status(model, now + 59_999), {
    tone: 'warning', text: '2 working · 1 blocked', tooltip: 'Workshop: Sort the tiles blocked for 59s\nupdated 12:00',
  });
  assert.deepEqual(status(model, now + 60_000), {
    tone: 'danger', text: '2 working · 1 blocked', tooltip: 'Workshop: Sort the tiles blocked for 1m\nupdated 12:01',
  });
});

test('dwell is per root key, continues across lane hand-off, and clears on recovery or removal', () => {
  const a = agent({ state: 'blocked', stateStartedAt: 0 });
  const b = agent({ key: 'demo|tree|other', subagents: [lane({ key: 'demo|tree|other|lane' })] });
  const first = trackNeedsInput([], [a], now);
  assert.equal(first[0]?.needsInputSince, now);
  const second = trackNeedsInput(first, [b, agent({ subagents: [lane({ state: 'waiting' })] })], now + 10_000);
  assert.deepEqual(second.map(row => [row.needsInput, row.needsInputSince]), [[true, now + 10_000], [true, now]]);
  const third = trackNeedsInput(second, [agent()], now + 20_000);
  assert.deepEqual(third.map(row => [row.needsInput, row.needsInputSince]), [[false, null]]);
  const fourth = trackNeedsInput(third, [a, b], now + 30_000);
  assert.deepEqual(fourth.map(row => row.needsInputSince), [now + 30_000, now + 30_000]);
  assert.equal(a.needsInputSince, null, 'tracking does not change parser rows');
});

test('both a waiting agent and a blocked subagent count as blocked', () => {
  const rows = trackNeedsInput([], [agent({ state: 'waiting', subagents: [lane()] })], now);
  assert.equal(status({ agents: { demo: source(rows) } }).text, '2 blocked');
});

test('unknown states warn without counting as blocks or keeping dwell alive', () => {
  const oldRows = trackNeedsInput([], [agent({ state: 'blocked' })], now);
  const rows = trackNeedsInput(oldRows, [agent({ state: 'unknown', subagents: [lane({ state: 'unknown' })] })], now + 60_000);
  assert.equal(rows[0]?.needsInputSince, null);
  assert.deepEqual(status({ agents: { demo: source(rows) } }, now + 60_000), {
    tone: 'warning', text: 'idle', tooltip: 'agents (demo): unknown state\nupdated 12:01',
  });
});

test('source failures warn independently without echoing errors into the tooltip', () => {
  const failed = { status: 'failing', error: 'not for display' } as const;
  assert.deepEqual(status({ agents: { demo: source([], failed) }, loops: source([], failed), pulls: source([], failed) }), {
    tone: 'warning', text: 'idle', tooltip: 'agents (demo) source failing\nloops source failing\npulls source failing\nupdated 12:00',
  });
});

test('a failed agent poll does not promote an unconfirmed block to red', () => {
  const rows = trackNeedsInput([], [agent({ state: 'blocked' })], now);
  const failed = (lastOkAt: number) => ({ agents: { demo: source(rows, { status: 'failing', lastOkAt }) } });
  assert.deepEqual(status(failed(now + 20_000), now + 60_000), {
    tone: 'warning', text: '1 blocked', tooltip: 'Workshop blocked for 20s\nagents (demo) source failing\nupdated 12:01',
  });
  assert.equal(status(failed(now + 60_000), now + 80_000).tone, 'danger');
});

test('non-draft failing and overdue PRs count; red takes precedence; reasons cap at three', () => {
  const overdue = pull({ cls: 'awaiting-review', overdue: true });
  const failing = pull({ number: 18, cls: 'failing' });
  assert.deepEqual(status({ pulls: source([overdue]) }), {
    tone: 'warning', text: '1 PR', tooltip: '1 PR awaiting review\nupdated 12:00',
  });
  assert.deepEqual(status({
    agents: { demo: source([agent()]), other: source([], { status: 'failing' }) },
    pulls: source([overdue, failing, { ...failing, isDraft: true }]), loops: source([], { status: 'failing' }),
  }), {
    tone: 'danger', text: '1 working · 2 PRs',
    tooltip: '1 PR failing\n1 PR awaiting review\nagents (other) source failing\nupdated 12:00',
  });
});

test('a configuration error overrides everything', () => {
  assert.deepEqual(status({ configError: 'Missing file', pulls: source([pull({ cls: 'failing' })]) }), {
    tone: 'danger', text: 'config error', tooltip: 'Missing file\nupdated 12:00',
  });
});
