import { createHash } from 'node:crypto';
import type { AgentRow, State, SubagentRow } from '../protocol.ts';
import { parseWaiting } from '../time.ts';

function object(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${path}: expected object`);
  return value as Record<string, unknown>;
}

function array(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${path}: expected array`);
  return value;
}

function string(value: unknown, path: string): string {
  if (typeof value !== 'string') throw new Error(`${path}: expected string`);
  return value;
}

function optionalString(value: unknown, path: string): string | null {
  return value == null ? null : string(value, path);
}

function optionalTimestamp(value: unknown, path: string): number | null {
  if (value == null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${path}: expected epoch milliseconds`);
  return value;
}

const warningsByRows = new WeakMap<AgentRow[], string>();

export function agentStateWarning(rows: AgentRow[]): string | undefined {
  return warningsByRows.get(rows);
}

function state(value: unknown, path: string, onUnknown?: (name: string) => void): State {
  const name = string(value, path);
  switch (name) {
    case 'working': case 'blocked': case 'waiting': case 'done': return name;
    default:
      onUnknown?.(name);
      return 'unknown';
  }
}

function needsInput(value: State): boolean {
  return value === 'blocked' || value === 'waiting';
}

function excerpt(value: string): string {
  return [...value.slice(0, 400)].slice(0, 200).join('');
}

export function isTerminalAddress(value: unknown): value is string {
  return typeof value === 'string' && /^term_[A-Za-z0-9_-]+$/.test(value);
}

function parseAgent(value: unknown, path: string, workspace: Pick<AgentRow, 'environment' | 'workspace' | 'workspacePath' | 'repo' | 'branch'>,
  worktreeId: string, onUnknown: (name: string) => void): AgentRow {
  const agent = object(value, path);
  const key = `${workspace.environment}|${worktreeId}|${string(agent.paneKey, `${path}.paneKey`)}`;
  const agentState = state(agent.state, `${path}.state`, onUnknown);
  const mainState = agent.mainAgent == null ? null : object(agent.mainAgent, `${path}.mainAgent`).state;
  const rawMessage = optionalString(agent.lastAssistantMessage, `${path}.lastAssistantMessage`);
  const conversationName = optionalString(agent.conversationName, `${path}.conversationName`);
  // A loop title is a deliberate marker, not a word found in prose, nor a lane's title.
  const marker = agent.parentPaneKey == null && conversationName !== null
    ? /^(?:pi|claude) loop (run-\d{8}-\d+)$/.exec(conversationName) : null;
  let loopRoot: AgentRow['loopRoot'];
  if (marker && marker[0] === conversationName && marker[1] !== undefined) {
    const waiting = parseWaiting(rawMessage);
    loopRoot = {
      runId: marker[1], waiting: waiting && { ...waiting, what: excerpt(waiting.what) }, unchangedSince: null,
      messageSignature: rawMessage === null ? null : createHash('sha256').update(rawMessage, 'utf16le').digest('hex'),
    };
  }
  const subagents: SubagentRow[] = agent.subagents == null ? [] : array(agent.subagents, `${path}.subagents`).map((value, index) => {
    const subpath = `${path}.subagents[${index}]`;
    const subagent = object(value, subpath);
    const id = string(subagent.id, `${subpath}.id`);
    return {
      id, key: `${key}|${id}`, state: state(subagent.state, `${subpath}.state`, onUnknown),
      description: optionalString(subagent.description, `${subpath}.description`),
      agentType: optionalString(subagent.agentType, `${subpath}.agentType`),
      startedAt: optionalTimestamp(subagent.startedAt, `${subpath}.startedAt`),
    };
  });
  return {
    ...workspace, workspaceId: worktreeId, key, state: agentState, subagents,
    ...(isTerminalAddress(agent.address) ? { address: agent.address } : {}),
    ...(loopRoot ? { loopRoot } : {}),
    agentType: optionalString(agent.agentType, `${path}.agentType`),
    mainState: mainState == null ? null : state(mainState, `${path}.mainAgent.state`),
    stateStartedAt: optionalTimestamp(agent.stateStartedAt, `${path}.stateStartedAt`),
    conversationName,
    message: rawMessage === null ? null : excerpt(rawMessage),
    needsInput: needsInput(agentState) || subagents.some((row) => needsInput(row.state)),
    needsInputSince: null,
  };
}

export function parseWorktreePs(json: unknown, environment: string): AgentRow[] | { error: string } {
  try {
    const result = object(object(json, '$').result, '$.result');
    let warning: string | undefined;
    const onUnknown = (name: string) => {
      warning ??= `unknown state ${JSON.stringify(name.length > 80 ? `${name.slice(0, 80)}…` : name)}`;
    };
    const rows = array(result.worktrees, '$.result.worktrees').flatMap((value, index) => {
      const path = `$.result.worktrees[${index}]`;
      const worktree = object(value, path);
      const id = string(worktree.worktreeId, `${path}.worktreeId`);
      const workspacePath = optionalString(worktree.path, `${path}.path`);
      const workspace = {
        environment, workspace: string(worktree.displayName, `${path}.displayName`),
        ...(workspacePath === null ? {} : { workspacePath }),
        repo: optionalString(worktree.repo, `${path}.repo`),
        branch: optionalString(worktree.branch, `${path}.branch`),
      };
      return array(worktree.agents, `${path}.agents`).map((agent, index) =>
        parseAgent(agent, `${path}.agents[${index}]`, workspace, id, onUnknown));
    });
    if (warning !== undefined) warningsByRows.set(rows, warning);
    return rows;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return { error: error.message };
  }
}
