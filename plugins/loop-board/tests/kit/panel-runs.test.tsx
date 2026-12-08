import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mockHost, mount } from 'orca/testing';
import type { TestPanel } from 'orca/testing';
import { ClosedLoopCard, RunningLoopCard } from '../../src/panel-runs.tsx';
import type { AgentKey, AgentRow, PullRow, RunStatusRow } from '../../src/protocol.ts';

const now = Date.parse('2030-01-01T12:00:00Z');
const repo = 'example/demo';
const run: NonNullable<RunStatusRow['run']> = {
  id: 'run-20300101-1', dir: '/example/demo/run', protocol: 'v5', startedAt: now - 3_900_000,
  unattended: false, closed: false, needsYou: [], needsYouAt: null, parked: [], closeout: null, lastMergedAt: null,
};
const agent: AgentRow = {
  key: 'root-a', environment: 'example', workspace: 'Demo', repo, branch: null,
  agentType: 'example', state: 'waiting', stateStartedAt: now - 60_000, mainState: null,
  conversationName: null, message: 'Unrelated conversation text', needsInput: false, needsInputSince: null,
  loopRoot: { runId: run.id, waiting: { what: 'checks to finish', deadline: now + 600_000 },
    messageSignature: null, unchangedSince: null },
  subagents: [{ key: 'lane-a', id: 'build', description: 'Build the map', agentType: 'worker',
    state: 'working', startedAt: now - 120_000 }],
};
const pull: PullRow = {
  number: 7, title: 'Add the map', url: 'https://github.com/example/demo/pull/7', repo,
  isDraft: false, autoMerge: false, headOid: 'abcd', cls: 'awaiting-review', overdue: false, greenForMinutes: 2,
};

function assertClean(panel: TestPanel) {
  assert.deepEqual(panel.errors, []);
  assert.deepEqual(panel.warnings, []);
  assert.deepEqual(panel.refusals, []);
  assert.deepEqual(panel.host.calls, []);
}

test('running card renders the matched run and delegates focus and pull presses', async () => {
  const focused: AgentKey[] = [];
  const opened: PullRow[] = [];
  const draft: PullRow = { ...pull, number: 8, title: 'Sketch the route', isDraft: true, cls: 'pending' };
  const panel = await mount(() => <RunningLoopCard agent={agent} run={run} repo={repo} pulls={[pull, draft]}
    pricedCostUsd={0} now={now} onFocus={key => focused.push(key)} onPull={row => opened.push(row)} />,
  { host: mockHost({ capabilities: [] }) });
  try {
    for (const text of [/example\/demo · run-20300101-1/, /Elapsed: 1h 5m/,
      /WAITING: checks to finish until 2030-01-01T12:10:00\.000Z/, /Build the map/, /^worker$/, /^working$/,
      /Age: 2m/, /example\/demo #7/, /^Awaiting review$/, /^Draft$/, /^Pending$/, /Priced root cost: \$0\.00/]) {
      assert.ok(panel.find({ text }), String(text));
    }
    assert.equal(panel.find({ text: /Unrelated conversation text/ }), null);
    assert.equal(panel.find({ type: 'Badge', text: 'waiting' })?.props.tone, 'warning');
    assert.ok(panel.find({ text: 'State age: 1m' }));
    assert.deepEqual(focused, []);
    assert.deepEqual(opened, []);
    await panel.press({ text: 'Focus root' });
    await panel.press({ label: pull.title });
    assert.deepEqual(focused, [agent.key]);
    assert.deepEqual(opened, [pull]);
    assert.strictEqual(opened[0], pull);
    assertClean(panel);
  } finally {
    await panel.unmount();
  }
});

test('running card distinguishes unavailable fields and shows no unavailable action', async () => {
  const { loopRoot: _, ...agentWithoutLoop } = agent;
  const panel = await mount(() => <RunningLoopCard agent={{ ...agentWithoutLoop, subagents: [] }}
    run={{ ...run, startedAt: null }} repo={null} pulls={[]} pricedCostUsd={null} now={now} />);
  try {
    for (const text of [/Unknown repository · run-20300101-1/, /Elapsed: unknown/, /Priced root cost: unknown/,
      /No live lanes/, /No open pull requests/]) assert.ok(panel.find({ text }), String(text));
    assert.equal(panel.find({ text: /WAITING:/ }), null);
    assert.equal(panel.find({ text: 'Focus root' }), null);
    assertClean(panel);
  } finally {
    await panel.unmount();
  }
});

test('closed card renders all lists, warns about decisions and delegates dismissal', async () => {
  let dismissed = 0;
  const closeout = { landed: ['Add the map'], parked: ['Rate route options'], decisions: ['Choose a route', 'Choose a key'] };
  const panel = await mount(() => <ClosedLoopCard runId={run.id} repo={repo} closeout={closeout}
    onDismiss={() => { dismissed++; }} />, { host: mockHost({ capabilities: [] }) });
  try {
    for (const text of [/example\/demo · run-20300101-1/, /^Closed$/, /^Landed$/, /^Parked$/, /^Decisions needed$/,
      /^Add the map$/, /^Rate route options$/, /^Choose a route$/, /^Choose a key$/]) {
      assert.ok(panel.find({ text }), String(text));
    }
    assert.equal(panel.find({ type: 'Badge', text: '2 decisions needed' })?.props.tone, 'warning');
    assert.equal(dismissed, 0);
    await panel.press({ text: 'Dismiss' });
    assert.equal(dismissed, 1);
    assert.ok(panel.find({ text: /^Choose a route$/ }), 'parent owns removal');
    assertClean(panel);
  } finally {
    await panel.unmount();
  }
});

test('empty and missing closeouts are not amber', async () => {
  for (const closeout of [{ landed: [], parked: [], decisions: [] }, null]) {
    const panel = await mount(() => <ClosedLoopCard runId={run.id} repo={repo} closeout={closeout} />);
    try {
      assert.ok(panel.find({ text: closeout ? 'Decisions needed' : 'No closeout summary available' }));
      assert.equal(panel.find({ type: 'Badge', text: /decisions? needed/i }), null);
      assert.equal(panel.find({ text: 'Dismiss' }), null);
      assertClean(panel);
    } finally {
      await panel.unmount();
    }
  }
});
