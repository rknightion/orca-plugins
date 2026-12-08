import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mockHost, mount } from 'orca/testing';
import * as panelModule from '../../src/panel.tsx';
import scenarios from '../../src/panel.check.ts';
import type { BoardModel, PullRow } from '../../src/protocol.ts';

const expectations = {
  empty: [/No agents/, /Last good/],
  blocked: [/Example workspace/, /blocked/, /Waiting for confirmation/],
  failing: [/Example workspace/, /Last good/, /output not understood/],
  configError: [/Configuration error/, /expected non-empty array/],
};

for (const name of Object.keys(scenarios) as (keyof typeof scenarios)[]) {
  test(`panel check: ${name}`, async () => {
    const panel = await mount(panelModule, { host: mockHost(scenarios[name]) });
    try {
      for (const text of expectations[name]) assert.ok(panel.find({ text }), String(text));
      assert.deepEqual(panel.errors, []);
      assert.deepEqual(panel.warnings, []);
      assert.deepEqual(panel.refusals, []);
    } finally {
      panel.unmount();
    }
  });
}

test('renders needs-you, stall and source failure details independently of the agent list', async () => {
  const empty = scenarios.empty.requests['board.state'];
  const exampleAgent = empty.agents.example;
  assert.ok(exampleAgent);
  const base = { checkoutKey: 'tree-a', runId: 'run-20300101-1', environment: 'example', workspace: 'Map', tone: 'warning' } as const;
  const state: BoardModel = { ...empty,
    needsYou: [{ ...base, key: 'need-a', kind: 'request', reason: 'Choose the title', lane: 'build', pr: 12, firstSeenAt: empty.now }],
    stalls: [{ ...base, key: 'stall-a', kind: 'no-merge', agentKey: null, reason: 'No merge for 160m' }],
    runStatus: { 'tree-a': { ...exampleAgent, rows: [], environment: 'example', workspace: 'Map', path: '/example/map',
      status: 'failing', failingSince: empty.now, error: 'example reader is unavailable' } },
  };
  const panel = await mount(panelModule, { host: mockHost({ requests: { 'board.state': state } }) });
  try {
    for (const text of [/Needs you/, /Choose the title/, /Lane: build/, /PR #12/, /Stalls/, /No merge for 160m/,
      /example reader is unavailable/, /Last good/]) assert.ok(panel.find({ text }), String(text));
    assert.deepEqual(panel.errors, []);
    assert.deepEqual(panel.warnings, []);
    assert.deepEqual(panel.refusals, []);
  } finally {
    panel.unmount();
  }
});

test('refreshes through the bridge and opens only GitHub pull requests on press', async () => {
  const empty = scenarios.empty.requests['board.state'];
  const pull: PullRow = {
    number: 7, title: 'Example change', url: 'https://github.com/example/demo/pull/7', repo: 'example/demo',
    isDraft: false, autoMerge: false, headOid: 'abcd', cls: 'awaiting-review', overdue: true, greenForMinutes: 25,
  };
  const pulls: BoardModel = { ...empty, pullsTotal: 3, pulls: {
    status: 'ok', lastOkAt: empty.now, failingSince: null, error: null, running: false,
    rows: [pull, { ...pull, number: 8, title: 'Other change', url: 'https://example.test/pull/8' }],
  } };
  const host = mockHost({ requests: { 'board.state': empty, 'board.refresh': pulls } });
  const panel = await mount(panelModule, { host });
  try {
    assert.equal(host.callsOf('shell.openExternal').length, 0);
    await panel.press({ text: 'Refresh now' });
    assert.ok(panel.find({ text: /Awaiting review/ }));
    assert.ok(panel.find({ text: /green for 25m/ }));
    assert.ok(panel.find({ text: /Showing 2 of 3/ }));
    assert.ok(panel.find({ text: /Other change/ }));
    await assert.rejects(panel.press({ text: /Other change/ }), /has no onPress/);
    await panel.press({ text: /Example change/ });
    assert.deepEqual(host.callsOf('shell.openExternal'), [{ url: pull.url }]);
    await panel.post('board.changed', scenarios.failing.requests['board.state']);
    assert.ok(panel.find({ text: /output not understood/ }));
    assert.equal(panel.find({ text: /Example change/ }), null);
    assert.deepEqual(panel.errors, []);
    assert.deepEqual(panel.warnings, []);
    assert.deepEqual(panel.refusals, []);
  } finally {
    panel.unmount();
  }
});
