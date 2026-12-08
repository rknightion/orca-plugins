import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentRow, RunStatusRow, RunStatusSource, SourceState } from '../../src/protocol.ts';
import { checkoutKey } from '../../src/run-attention.ts';
import { runningRunInfo } from '../../src/run-repos.ts';

const now = Date.UTC(2030, 0, 1);
const id = 'run-20300101-1';
function agent(path: string, runId = id): AgentRow {
  return { workspacePath: path, key: path, environment: 'sample', workspace: 'Reader', repo: null,
    branch: null, agentType: null, state: 'working', mainState: null, stateStartedAt: null,
    conversationName: null, message: null, subagents: [], needsInput: false, needsInputSince: null,
    loopRoot: { runId, waiting: null, messageSignature: null, unchangedSince: null } };
}
function source<T>(rows: T[]): SourceState<T> {
  return { rows, status: 'ok', running: false, error: null, lastOkAt: now, failingSince: null };
}
function status(row: AgentRow, repo: string | null, run?: Partial<NonNullable<RunStatusRow['run']>>): RunStatusSource {
  const path = row.workspacePath ?? '';
  return { ...source<RunStatusRow>([{ version: 1, checkout: path, repo, run: {
    id, dir: path, protocol: 'v5', startedAt: now, closed: false, unattended: false, needsYou: [],
    needsYouAt: null, parked: [], closeout: null, lastMergedAt: null, ...run,
  } }]), environment: row.environment, workspace: row.workspace, path };
}

test('selects only fresh matching open runs and deduplicates GitHub repos', () => {
  const [a, b, c, d, e, f] = [
    agent('/example/one'), agent('/example/two'), agent('/example/closed'),
    agent('/example/stale'), agent('/example/mismatch'), agent('/example/not-github'),
  ];
  const runStatus = {
    [checkoutKey(a)]: status(a, 'sample/atlas'), [checkoutKey(b)]: status(b, 'Sample/Atlas'),
    [checkoutKey(c)]: status(c, 'sample/closed', { closed: true }),
    [checkoutKey(d)]: { ...status(d, 'sample/stale'), lastOkAt: now - 81_000 },
    [checkoutKey(e)]: status(e, 'sample/old', { id: 'run-20300101-2' }), [checkoutKey(f)]: status(f, null),
  };
  const agents = { sample: source([a, b, c, d, e, f]) };
  assert.deepEqual(runningRunInfo({ agents, runStatus, loops: null }, now), { running: true, repos: ['sample/atlas'] });
  assert.deepEqual(runningRunInfo({ agents: { sample: source([f]) }, runStatus, loops: null }, now), { running: true, repos: [] });
  assert.deepEqual(runningRunInfo({ agents, runStatus, loops: null }, now + 36_000), { running: false, repos: [] });
});

test('fresh catalogue runs drive usage colour but do not add default branch repositories', () => {
  const loop = { id: 1, status: 'running' as const, repo: 'sample/atlas', launchedAt: now,
    wallSeconds: 0, lanes: 1, commits: 0, toolErrors: 0 };
  const model = { agents: {}, loops: source([loop]) };
  assert.deepEqual(runningRunInfo(model, now), { running: true, repos: [] });
  assert.deepEqual(runningRunInfo(model, now + 151_000), { running: false, repos: [] });
  assert.deepEqual(runningRunInfo({ ...model, loops: { ...model.loops, status: 'failing' } }, now), { running: false, repos: [] });
});
