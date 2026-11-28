import type { AgentRow, State, SubagentRow } from '../protocol.ts';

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

function parseAgent(value: unknown, path: string, workspace: Pick<AgentRow, 'environment' | 'workspace' | 'repo' | 'branch'>,
  worktreeId: string, onUnknown: (name: string) => void): AgentRow {
  const agent = object(value, path);
  const key = `${workspace.environment}|${worktreeId}|${string(agent.paneKey, `${path}.paneKey`)}`;
  const agentState = state(agent.state, `${path}.state`, onUnknown);
  const mainState = agent.mainAgent == null ? null : object(agent.mainAgent, `${path}.mainAgent`).state;
  const rawMessage = optionalString(agent.lastAssistantMessage, `${path}.lastAssistantMessage`);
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
    ...workspace, key, state: agentState, subagents,
    agentType: optionalString(agent.agentType, `${path}.agentType`),
    mainState: mainState == null ? null : state(mainState, `${path}.mainAgent.state`),
    stateStartedAt: optionalTimestamp(agent.stateStartedAt, `${path}.stateStartedAt`),
    conversationName: optionalString(agent.conversationName, `${path}.conversationName`),
    message: rawMessage === null ? null : [...rawMessage.slice(0, 400)].slice(0, 200).join(''),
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
      const workspace = {
        environment, workspace: string(worktree.displayName, `${path}.displayName`),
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
