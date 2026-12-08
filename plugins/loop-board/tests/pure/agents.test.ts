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
    key: 'sample|tree-a|pane-a', environment: 'sample', workspace: 'Map editor', workspaceId: 'tree-a',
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
  const [, second] = rows;
  assert.ok(second);
  assert.equal(second.key, 'sample|tree-b|pane-a');
  assert.equal(second.needsInput, false);
});

test('normalises missing optional fields to null or an empty subagent list', () => {
  const json: unknown = JSON.parse(readFileSync(new URL('../../fixtures/worktree-ps.missing-fields.json', import.meta.url), 'utf8'));
  assert.deepEqual(parseWorktreePs(json, 'sample'), [{
    key: 'sample|tree-a|pane-a', environment: 'sample', workspace: 'Map editor', workspaceId: 'tree-a',
    repo: null, branch: null, agentType: null, state: 'waiting', mainState: null,
    stateStartedAt: null, conversationName: null, message: null, subagents: [],
    needsInput: true, needsInputSince: null,
  }]);
});

test('keeps only valid top-level agent terminal addresses without dropping rows', () => {
  const json = good();
  const tree = json.result.worktrees[0];
  tree.agents = ['term_sample-1', undefined, null, 12, 'term_', 'example-address', 'term_sample\n',
    'term_sample --json', 'term_sample\0'].map((address, index) => ({
    address, paneKey: `pane-${index}`, state: 'working',
    subagents: [{ id: 'lane-a', state: 'working', address: 'term_subagent' }],
  }));
  tree.agents[1].handle = 'term_other_field';
  const rows = parseWorktreePs(json, 'sample');
  assert.ok(Array.isArray(rows));
  assert.equal(rows.length, tree.agents.length + 1);
  const first = rows[0];
  assert.ok(first?.subagents[0]);
  assert.equal(first.address, 'term_sample-1');
  assert.equal(Object.hasOwn(first.subagents[0], 'address'), false);
  assert.ok(rows.slice(1).every((row) => !Object.hasOwn(row, 'address')));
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

test('recognises only explicit top-level loop titles and inspects the full message', () => {
  const json = good();
  const tree = json.result.worktrees[0];
  tree.path = '/example/first';
  const common = { state: 'working', address: 'example-address', mainAgent: { state: 'done' } };
  tree.agents = [
    { ...common, paneKey: 'root', parentPaneKey: null, conversationName: 'pi loop run-20300101-1',
      lastAssistantMessage: 'x'.repeat(210) + '\nWAITING: review until 2030-01-01T12:00Z' },
    { ...common, paneKey: 'interactive', conversationName: 'Review the plugin loop' },
    { ...common, paneKey: 'child', parentPaneKey: 'root', conversationName: 'pi loop run-20300101-1' },
    { ...common, paneKey: 'claude-root', conversationName: 'claude loop run-20300101-2' },
  ];
  const rows = parseWorktreePs(json, 'sample');
  assert.ok(Array.isArray(rows));
  const [first, second, third, fourth] = rows;
  assert.ok(first && second && third && fourth);
  assert.equal(first.workspaceId, 'tree-a');
  assert.equal(first.workspacePath, '/example/first');
  assert.deepEqual(first.subagents, []);
  assert.equal(first.message, 'x'.repeat(200));
  assert.equal(first.loopRoot?.runId, 'run-20300101-1');
  assert.deepEqual(first.loopRoot?.waiting, { what: 'review', deadline: Date.UTC(2030, 0, 1, 12) });
  assert.equal(second.loopRoot, undefined);
  assert.equal(third.loopRoot, undefined);
  assert.equal(fourth.loopRoot?.runId, 'run-20300101-2');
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
  const first = rows[0];
  assert.ok(first?.subagents[0]);
  assert.equal(first.state, 'unknown');
  assert.equal(first.subagents[0].state, 'unknown');
  assert.equal(first.mainState, 'blocked');
  assert.equal(first.needsInput, false);
  assert.equal(first.message, 'a'.repeat(199) + '🗺');
});
