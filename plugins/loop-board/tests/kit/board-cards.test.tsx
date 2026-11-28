import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mockHost, mount } from 'orca/testing';
import * as panel from '../../src/panel.tsx';
import type { AgentRow, BoardModel } from '../../src/protocol.ts';

const now = Date.UTC(2030, 0, 1, 12);
const root: AgentRow = { key: 'root', environment: 'example', workspace: 'Atlas', address: 'term_example',
  repo: 'example/atlas', branch: null, agentType: 'example-agent', state: 'working', mainState: null,
  stateStartedAt: now, conversationName: 'Root flat row', message: null, subagents: [], needsInput: false, needsInputSince: null,
};
const run = { id: 'run-20300101-1', dir: '/example/atlas/codex/run-20300101-1', protocol: 'v5' as const, startedAt: now,
  unattended: false, closed: false, needsYou: [], needsYouAt: null, parked: [], closeout: null, lastMergedAt: null,
};
const state: BoardModel = {
  now, configError: null, loops: null, pulls: null, pullsTotal: null,
  status: { text: '1 closeout', tone: 'warning', tooltip: 'Closeout decisions needed' },
  agents: { example: { rows: [root, { ...root, key: 'ordinary', conversationName: 'Ordinary agent' }],
    status: 'ok', lastOkAt: now, failingSince: null, error: null, running: false } },
  runningCards: [{ key: 'running-a', agent: root, repo: root.repo, run, pulls: [], pricedCostUsd: 0 }],
  closeoutCards: [{ key: 'closed-a', runId: 'run-20300101-0', repo: root.repo,
    closeout: { landed: [], parked: [], decisions: ['Choose a route'] } }],
};

test('the board replaces only the run root row and wires focus and closeout dismissal', async () => {
  const focus: unknown[] = [];
  const dismissed: unknown[] = [];
  const mounted = await mount(panel, { host: mockHost({ requests: {
    'board.state': state,
    'board.focus': (input: unknown) => { focus.push(input); return { ok: false, error: 'example failure' }; },
    'board.dismiss': (input: unknown) => { dismissed.push(input); return { ...state, closeoutCards: [] }; },
  } }) });
  try {
    assert.ok(mounted.find({ text: /Priced root cost: \$0\.00/ }));
    assert.equal(mounted.find({ text: 'Root flat row' }), null);
    assert.ok(mounted.find({ label: 'Ordinary agent' }));
    await mounted.press({ text: 'Focus root' });
    await mounted.press({ label: 'Ordinary agent' });
    assert.deepEqual(focus, [{ key: 'root' }, { key: 'ordinary' }]);
    assert.ok(mounted.find({ text: 'could not switch: example failure' }));
    await mounted.post('board.changed', state);
    assert.ok(mounted.find({ text: 'could not switch: example failure' }), 'polls do not hide action errors');
    assert.ok(mounted.find({ text: '1 decision needed' }));
    await mounted.press({ text: 'Dismiss' });
    assert.deepEqual(dismissed, [{ key: 'closed-a' }]);
    assert.equal(mounted.find({ text: '1 decision needed' }), null);
    assert.deepEqual(mounted.errors, []);
    assert.deepEqual(mounted.warnings, []);
    assert.deepEqual(mounted.refusals, []);
  } finally { await mounted.unmount(); }
});
