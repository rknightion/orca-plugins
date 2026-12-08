import { defineCheck } from 'orca/testing';
import type { AgentRow, BoardModel, SourceState } from './protocol.ts';

const now = Date.UTC(2030, 0, 1, 12);
const source: SourceState<AgentRow> = {
  status: 'ok', rows: [], lastOkAt: now - 20_000, failingSince: null, error: null, running: false,
};
const empty: BoardModel = {
  now, status: { text: 'idle', tone: 'neutral', tooltip: 'updated 12:00' },
  agents: { example: source }, loops: null, pulls: null, pullsTotal: null, configError: null,
};
const agent: AgentRow = {
  key: 'example|tree-1|pane-1', environment: 'example', workspace: 'Example workspace',
  repo: 'example/demo', branch: 'refs/heads/demo', agentType: 'example-agent', state: 'blocked', mainState: null,
  stateStartedAt: now - 10_000, conversationName: null, message: 'Waiting for confirmation.',
  subagents: [], needsInput: true, needsInputSince: now - 5_000,
};
const blockedSource: SourceState<AgentRow> = { ...source, rows: [agent] };
const blocked: BoardModel = {
  ...empty, status: { text: '1 blocked', tone: 'warning', tooltip: 'Example workspace blocked for 5s\nupdated 12:00' },
  agents: { example: blockedSource },
};
const failing: BoardModel = {
  ...blocked, agents: { example: {
    ...blockedSource, status: 'failing', failingSince: now - 1000,
    error: 'output not understood: $.result.worktrees: expected array',
  } },
};
const configError = '~/.config/orca-plugins/loop-board.json: $.environments: expected non-empty array';

export default defineCheck({
  empty: { requests: { 'board.state': empty } },
  blocked: { requests: { 'board.state': blocked } },
  failing: { requests: { 'board.state': failing } },
  configError: { requests: { 'board.state': {
    ...empty, agents: {}, configError,
    status: { text: 'config error', tone: 'danger', tooltip: `${configError}\nupdated 12:00` },
  } } },
});
