export const defaultConfigPath = '~/.config/orca-plugins/drift-light.json';

export const failureCauseLabels = {
  timeout: 'Timed out',
  'spawn-failure': 'Could not start',
  signal: 'Stopped by a signal',
} as const;

export type FailureCause = keyof typeof failureCauseLabels;

export type HistoryRow = { result: 'ok' | 'drift' | 'error'; at: number };

export type CheckState = {
  id: string;
  label: string;
  result: 'never-run' | 'ok' | 'drift' | 'error';
  running: boolean;
  lastRunAt: number | null;
  durationMs: number | null;
  exitCode: number | null;
  cause: FailureCause | null;
  truncated: boolean;
  outputTail: string;
  fingerprint?: string;
  acknowledged?: boolean;
  group?: string;
  fix?: string;
  history?: readonly HistoryRow[];
};

export type DriftModel = {
  status: { text: string; tone: 'neutral' | 'success' | 'warning' | 'danger'; tooltip: string };
  checks: CheckState[];
  configError: string | null;
  now: number;
};

declare module 'orca' {
  interface PluginRequests {
    'drift.state': { input: Record<string, never>; output: DriftModel };
    'drift.reload': { input: Record<string, never>; output: DriftModel };
    'drift.run': { input: { id?: string }; output: DriftModel };
    'drift.acknowledge': { input: { id: string; fingerprint: string; acknowledged: boolean }; output: DriftModel };
  }
  interface PluginPanelEvents {
    'drift.changed': DriftModel;
  }
}
