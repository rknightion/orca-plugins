import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCloseoutCards, runningLoopCards } from '../../src/run-cards.ts';
import { checkoutKey } from '../../src/run-attention.ts';
import type { AgentRow, LoopRow, PullRow, RunStatusRow, RunStatusSource, SourceState } from '../../src/protocol.ts';

const now = Date.UTC(2030, 0, 2, 12);
const hour = 3_600_000;
const runId = 'run-20300102-1';
const repo = 'example/atlas';
const agent: AgentRow = {
  key: 'example|tree-a|pane-a', environment: 'example', workspace: 'Atlas',
  workspacePath: '/example/atlas', repo, branch: null, agentType: 'example-agent',
  state: 'working', mainState: null, stateStartedAt: now, conversationName: null, message: null,
  loopRoot: { runId, waiting: null, messageSignature: null, unchangedSince: now },
  subagents: [], needsInput: false, needsInputSince: null,
};
const row: NonNullable<RunStatusRow['run']> = {
  id: runId, dir: '/example/atlas/codex/run-20300102-1', protocol: 'v5', startedAt: now - hour,
  unattended: false, closed: false, needsYou: [], parked: [], needsYouAt: null, closeout: null, lastMergedAt: null,
};
const closeout = { landed: ['Map the coast'], parked: [], decisions: ['Choose a scale'] };
function state<T>(rows: T[]): SourceState<T> {
  return { rows, status: 'ok', lastOkAt: now, failingSince: null, error: null, running: false };
}
function status(run: RunStatusRow['run'], root = agent, slug = repo): RunStatusSource {
  const path = root.workspacePath ?? '';
  return { ...state<RunStatusRow>([{ version: 1, checkout: path, repo: slug, run }]),
    environment: root.environment, workspace: root.workspace, path };
}

test('cards require the exact root/run and attach only its repository pulls and workspace cost', () => {
  const pull: PullRow = { number: 3, title: 'Map the coast', url: 'https://github.com/example/atlas/pull/3',
    repo, isDraft: false, autoMerge: false, headOid: 'abcd', cls: 'ready', overdue: false, greenForMinutes: 5 };
  const other: AgentRow = { ...agent, workspacePath: '/example/islands', key: 'example|tree-b|pane-a' };
  const { loopRoot: _, ...otherPane } = agent;
  const model = { agents: { example: state([agent, other, { ...otherPane, key: 'other-pane' }]) },
    runStatus: { [checkoutKey(agent)]: status(row), [checkoutKey(other)]: status({ ...row, id: 'run-20300102-2' }, other) },
    pulls: state([pull, { ...pull, number: 4, repo: 'example/islands' }]) };
  const cards = runningLoopCards(model, [
    { cwd: '/example/islands', pricedCostUsd: 9, lastEventAt: now },
    { cwd: agent.workspacePath ?? '', pricedCostUsd: 0, lastEventAt: now },
  ]);
  assert.deepEqual(cards.map(c => [c.agent.key, c.repo, c.pulls.map(p => p.number), c.pricedCostUsd]),
    [[agent.key, repo, [3], 0]]);
  assert.deepEqual(runningLoopCards({ ...model, runStatus: { [checkoutKey(agent)]: status({ ...row, closed: true }) } }, []), []);
});

test('a recorded closeout stays after its source disappears and dismisses only that checkout/run', () => {
  const cards = createCloseoutCards();
  const other = { ...agent, workspacePath: '/example/islands' };
  const firstKey = checkoutKey(agent);
  const otherKey = checkoutKey(other);
  const startedAt = now - 15 * hour;
  cards.observe({ [firstKey]: status({ ...row, startedAt }) }, [], now);
  cards.observe({ [firstKey]: status({ ...row, startedAt, closed: true, closeout }),
    [otherKey]: status({ ...row, closed: true, closeout }, other, 'example/islands') }, [], now);
  const shown = cards.rows();
  assert.deepEqual(shown.map(c => c.repo), [repo, 'example/islands']);
  const firstShown = shown[0];
  assert.ok(firstShown);
  assert.deepEqual(firstShown.closeout, closeout);
  cards.dismiss(firstShown.key);
  cards.observe({ [firstKey]: status({ ...row, startedAt, closed: true, closeout }) }, [], now + 20 * hour);
  assert.deepEqual(cards.rows().map(c => c.repo), ['example/islands']);
});

test('on startup tracks recent closeouts and rejects old ones unless the catalogue dates their finish', () => {
  const cards = createCloseoutCards();
  const key = checkoutKey(agent);
  const startedAt = now - 13 * hour;
  const closed = status({ ...row, startedAt, closed: true, closeout });
  cards.observe({ [key]: closed }, [], now);
  assert.deepEqual(cards.rows(), []);
  const loop: LoopRow = { id: 3, status: 'finished', repo, launchedAt: startedAt - 120_000,
    wallSeconds: 13 * 3600 - 3600, lanes: 2, commits: 3, toolErrors: 0 };
  cards.observe({ [key]: closed }, [loop], now);
  assert.deepEqual(cards.rows().map(c => c.runId), [runId]);
  const restart = createCloseoutCards();
  restart.observe({ [key]: closed }, [loop], now + 12 * hour);
  assert.deepEqual(restart.rows(), []);
  restart.observe({ [key]: status({ ...row, closed: true, closeout }) }, [], now);
  assert.deepEqual(restart.rows().map(c => c.runId), [runId]);
});
