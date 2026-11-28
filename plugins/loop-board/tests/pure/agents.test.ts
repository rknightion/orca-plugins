import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseWorktreePs } from '../../src/sources/agents.ts';

const good = () => JSON.parse(readFileSync(new URL('../../fixtures/worktree-ps.good.json', import.meta.url), 'utf8'));

test('maps panes and subagents with stable keys, keeping a working root with a blocked lane', () => {
  const rows = parseWorktreePs(good(), 'sample');
  assert.ok(Array.isArray(rows));
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    key: 'sample|tree-a|pane-a', environment: 'sample', workspace: 'Map editor',
    repo: 'example/atlas', branch: 'refs/heads/labels', agentType: 'example-agent',
    state: 'working', mainState: 'done', stateStartedAt: 1735732800000,
    conversationName: 'Label the map', message: 'The labels are ready for review.',
    needsInput: true, needsInputSince: null,
    subagents: [
      { key: 'sample|tree-a|pane-a|lane-a', id: 'lane-a', state: 'blocked', startedAt: 1735732860000, agentType: 'example-agent', description: 'Check labels' },
      { key: 'sample|tree-a|pane-a|lane-b', id: 'lane-b', state: 'working', startedAt: null, agentType: null, description: 'Check the key' },
      { key: 'sample|tree-a|pane-a|lane-c', id: 'lane-c', state: 'done', startedAt: null, agentType: null, description: null },
    ],
  });
  assert.equal(rows[1].key, 'sample|tree-b|pane-a');
  assert.equal(rows[1].needsInput, false);
});

test('normalises missing optional fields to null or an empty subagent list', () => {
  const json: unknown = JSON.parse(readFileSync(new URL('../../fixtures/worktree-ps.missing-fields.json', import.meta.url), 'utf8'));
  assert.deepEqual(parseWorktreePs(json, 'sample'), [{
    key: 'sample|tree-a|pane-a', environment: 'sample', workspace: 'Map editor',
    repo: null, branch: null, agentType: null, state: 'waiting', mainState: null,
    stateStartedAt: null, conversationName: null, message: null, subagents: [],
    needsInput: true, needsInputSince: null,
  }]);
});

test('reports the malformed path without accepting a partial snapshot', () => {
  const wrong: unknown = JSON.parse(readFileSync(new URL('../../fixtures/worktree-ps.wrong-shape.json', import.meta.url), 'utf8'));
  for (const json of [wrong, { result: {} }]) {
    assert.deepEqual(parseWorktreePs(json, 'sample'), { error: '$.result.worktrees: expected array' });
  }
  const json = good();
  delete json.result.worktrees[1].agents[0].state;
  assert.deepEqual(parseWorktreePs(json, 'sample'), { error: '$.result.worktrees[1].agents[0].state: expected string' });
});

test('retains unknown states without treating them or the main agent state as needing input', () => {
  const json = good();
  const agent = json.result.worktrees[0].agents[0];
  agent.state = 'new-state';
  agent.mainAgent.state = 'blocked';
  agent.subagents[0].state = 'new-lane-state';
  agent.lastAssistantMessage = 'a'.repeat(199) + '🗺' + 'discarded';
  const rows = parseWorktreePs(json, 'sample');
  assert.ok(Array.isArray(rows));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].state, 'unknown');
  assert.equal(rows[0].subagents[0].state, 'unknown');
  assert.equal(rows[0].mainState, 'blocked');
  assert.equal(rows[0].needsInput, false);
  assert.equal(rows[0].message, 'a'.repeat(199) + '🗺');
});
