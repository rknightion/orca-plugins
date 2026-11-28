import type { CloseoutCard, RunningCard } from './run-cards.ts';
import type { DefaultBranchRow } from './sources/default-branches.ts';
import type { RateLimitRow } from './sources/rate-limits.ts';

export type AgentKey = string;
export type SubagentKey = string;
export type CheckoutKey = string;

export type LoopRoot = {
  runId: string;
  waiting: { what: string; deadline: number } | null; // Epoch milliseconds.
  messageSignature: string | null; // Full message fingerprint, not display text.
  unchangedSince: number | null; // First contiguous working observation.
};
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
  address?: string; // Orca terminal handle scoped to the environment.
  environment: string;
  workspace: string;
  workspaceId?: string;
  workspacePath?: string;
  loopRoot?: LoopRoot;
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

export type RunStatusRow = {
  version: 1;
  checkout: string;
  repo: string | null;
  run: {
    id: string;
    dir: string;
    protocol: 'v5' | null;
    startedAt: number | null; // All timestamps here are epoch milliseconds.
    unattended: boolean;
    closed: boolean;
    needsYou: { lane: string | null; pr: number | null; what: string }[];
    needsYouAt: number | null;
    parked: { title: string }[];
    closeout: { landed: string[]; parked: string[]; decisions: string[] } | null;
    lastMergedAt: number | null;
  } | null;
};

export type RunStatusSource = SourceState<RunStatusRow> & {
  environment: string;
  workspace: string;
  path: string | null; // Requested path, not the producer's canonical checkout path.
};

type RunAttention = {
  key: string; // Opaque dedupe key. Never construct it from a display label.
  checkoutKey: CheckoutKey;
  runId: string;
  environment: string;
  workspace: string;
  tone: 'warning' | 'danger';
  reason: string;
};

export type NeedsYouRow = RunAttention & {
  kind: 'request' | 'parked' | 'unattended';
  lane: string | null;
  pr: number | null;
  firstSeenAt: number;
};

export type StallRow = RunAttention & {
  kind: 'missed-wake' | 'no-merge' | 'silent-root';
  agentKey: AgentKey | null; // No-merge is run-level.
};

// Model returned by board.state and board.refresh, and posted as board.changed.
export type BoardModel = {
  status: { text: string; tone: 'neutral' | 'warning' | 'danger'; tooltip: string };
  agents: Record<string, SourceState<AgentRow>>;
  loops: SourceState<LoopRow> | null;
  pulls: SourceState<PullRow> | null;
  pullsTotal: number | null;
  runStatus?: Record<CheckoutKey, RunStatusSource>;
  runningCards?: RunningCard[];
  closeoutCards?: CloseoutCard[];
  costs?: Omit<SourceState<never>, 'rows'>;
  rateLimits?: SourceState<RateLimitRow> & { warnPercent: number; loopRunning: boolean };
  defaultBranches?: SourceState<DefaultBranchRow>;
  needsYou?: NeedsYouRow[];
  stalls?: StallRow[];
  configError: string | null;
  now: number;
};
