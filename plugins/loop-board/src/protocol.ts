export type AgentKey = string;
export type SubagentKey = string;
export type State = 'working' | 'blocked' | 'waiting' | 'done' | 'unknown';

export type SubagentRow = {
  key: SubagentKey;
  id: string;
  description: string | null;
  agentType: string | null;
  state: State;
  startedAt: number | null; // Epoch milliseconds.
};

export type AgentRow = {
  key: AgentKey;
  environment: string;
  workspace: string;
  repo: string | null;
  branch: string | null;
  agentType: string | null;
  state: State;
  mainState: State | null;
  stateStartedAt: number | null; // Epoch milliseconds.
  conversationName: string | null;
  message: string | null; // First 200 characters.
  subagents: SubagentRow[];
  needsInput: boolean;
  needsInputSince: number | null; // Local clock; set by the worker.
};

export type LoopRow = {
  id: number;
  status: 'running' | 'finished' | 'stale';
  repo: string;
  launchedAt: number; // Epoch milliseconds.
  wallSeconds: number;
  lanes: number;
  commits: number;
  toolErrors: number;
};

export type PullRow = {
  number: number;
  title: string;
  url: string;
  repo: string;
  isDraft: boolean;
  autoMerge: boolean;
  headOid: string;
  cls: 'failing' | 'pending' | 'awaiting-review' | 'ready';
  overdue: boolean;
  greenForMinutes: number | null;
};

export type SourceState<T> = {
  status: 'never' | 'ok' | 'failing';
  rows: T[];
  lastOkAt: number | null;
  failingSince: number | null;
  error: string | null;
  running: boolean;
};

// Model returned by board.state and board.refresh, and posted as board.changed.
export type BoardModel = {
  status: { text: string; tone: 'neutral' | 'warning' | 'danger'; tooltip: string };
  agents: Record<string, SourceState<AgentRow>>;
  loops: SourceState<LoopRow> | null;
  pulls: SourceState<PullRow> | null;
  pullsTotal: number | null;
  configError: string | null;
  now: number;
};
