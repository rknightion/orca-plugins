import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { OrcaWorkerApi } from 'orca/worker';
import { loadConfig, validateConfig } from './config.ts';
import type { BoardConfig } from './config.ts';
import { deriveStatus, trackNeedsInput } from './derive.ts';
import type { AgentRow, BoardModel, LoopRow, PullRow, SourceState } from './protocol.ts';
import { run } from './runner.ts';
import type { RunResult } from './runner.ts';
import { agentStateWarning, parseWorktreePs } from './sources/agents.ts';
import { parseLoops } from './sources/loops.ts';
import { buildPullsArgv, classifyPull, parsePulls } from './sources/pulls.ts';

declare module 'orca' {
  interface PluginRequests {
    'board.state': { input: Record<string, never>; output: BoardModel };
    'board.refresh': { input: Record<string, never>; output: BoardModel };
  }
  interface PluginPanelEvents { 'board.changed': BoardModel }
}

const defaultPath = '~/.config/orca-plugins/loop-board.json';
const configEveryMs = 60_000;
const maxTooltipUnits = 256;

function boundedTooltip(tooltip: string): string {
  if (tooltip.length <= maxTooltipUnits) return tooltip;
  // deriveStatus always ends with the update time. Keep it even when a reason is long.
  const footer = tooltip.slice(tooltip.lastIndexOf('\n'));
  const reasons = tooltip.slice(0, maxTooltipUnits - footer.length - 1).replace(/[\uD800-\uDBFF]$/, '');
  return `${reasons}…${footer}`;
}

type Payload<T> = { rows: T[]; total?: number; warning?: string };
type Active = { start: () => boolean; timer: ReturnType<typeof setInterval> };
type Source<T> = Active & { argv: string[]; value: SourceState<T>; total: number | null };

function fileStamp(path: string): string | null {
  const expanded = path === '~' ? homedir() : path.startsWith('~/') ? join(homedir(), path.slice(2)) : path;
  try {
    const s = statSync(expanded, { bigint: true });
    // Include metadata as well as mtime so a permissions change or atomic replacement triggers validation.
    return `${s.dev}:${s.ino}:${s.mtimeNs}:${s.ctimeNs}`;
  } catch {
    return null;
  }
}

function commandError(result: RunResult): string | null {
  if (result.timedOut) return 'command timed out';
  if (result.spawnError !== null) return `cannot start command: ${result.spawnError}`;
  if (result.signal) return `command terminated by ${result.signal}`;
  if (result.exitCode !== 0) return `command exited ${result.exitCode ?? 'without a status'}`;
  if (result.truncated) return 'command output exceeded the limit';
  return null;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function pluginKey(json: unknown): string | undefined {
  const plugins = object(object(json)?.result)?.plugins;
  if (!Array.isArray(plugins)) return undefined;
  let fallback: string | undefined;
  for (const entry of plugins) {
    const plugin = object(entry);
    const key = plugin?.pluginKey;
    if (typeof key !== 'string' || !key.endsWith('.loop-board') || plugin?.status !== 'running') continue;
    if (plugin.isDev === false) return key;
    fallback ??= key;
  }
  return fallback;
}

let stopWorker: (() => void) | undefined;

export default async function activate(orca: OrcaWorkerApi) {
  let stopped = false;
  let config: BoardConfig | null = null;
  let configError: string | null = null;
  let stamp: string | null = null;
  let loading = false;
  let agents = new Map<string, Source<AgentRow>>();
  let loops: Source<LoopRow> | null = null;
  let pulls: Source<PullRow> | null = null;
  const active = new Map<string, Active>();
  // Keep this across reloads: a replacement source cannot overlap its old process.
  const inFlight = new Set<string>();

  function snapshot(): BoardModel {
    const now = Date.now();
    const reviewWaitMinutes = config?.reviewWaitMinutes;
    const body: Omit<BoardModel, 'status'> = {
      now, configError,
      agents: Object.fromEntries(Array.from(agents, ([name, source]) => [name, source.value])),
      loops: loops?.value ?? null,
      pulls: pulls && reviewWaitMinutes !== undefined ? {
        ...pulls.value,
        rows: pulls.value.rows.map(row => ({ ...row, ...classifyPull(row, now, reviewWaitMinutes) })),
      } : null,
      pullsTotal: pulls?.total ?? null,
    };
    const status = deriveStatus(body, config, now);
    return { ...body, status: { ...status, tooltip: boundedTooltip(status.tooltip) } };
  }

  function publish(): BoardModel {
    const model = snapshot();
    void orca.host.call('statusBar.update', { id: 'board', ...model.status })
      .catch(() => orca.log('status bar update failed'));
    try {
      void Promise.resolve(orca.panels.post('board.changed', model)).catch(() => orca.log('board post failed'));
    } catch {
      orca.log('board post failed');
    }
    return model;
  }

  function source<T>(id: string, argv: string[], everyMs: number, timeoutMs: number,
    parse: (json: unknown, previous: T[], now: number) => Payload<T> | { error: string },
    previous: Source<T> | null = null): Source<T> {
    if (previous && JSON.stringify(argv) === JSON.stringify(previous.argv)) return previous;
    if (previous) clearInterval(previous.timer);
    const current: Source<T> = {
      argv, total: null,
      value: { status: 'never', rows: [], lastOkAt: null, failingSince: null, error: null, running: false },
      timer: setInterval(() => current.start(), everyMs),
      start() {
        if (stopped || active.get(id) !== current || inFlight.has(id)) return false;
        inFlight.add(id);
        current.value = { ...current.value, running: true };
        void poll();
        return true;
      },
    };
    active.set(id, current);
    async function poll() {
      try {
        const result = await run(argv, { timeoutMs });
        const now = Date.now();
        let error = commandError(result);
        let payload: Payload<T> | undefined;
        if (error === null) {
          let json: unknown;
          try { json = JSON.parse(result.stdout); }
          catch { error = 'output not understood: invalid JSON'; }
          if (error === null) {
            const parsed = parse(json, current.value.rows, now);
            if ('error' in parsed) error = `output not understood: ${parsed.error}`;
            else payload = parsed;
          }
        }
        if (stopped) return;
        if (payload) {
          current.value = { status: 'ok', rows: payload.rows, lastOkAt: now, failingSince: null,
            error: payload.warning ?? null, running: false };
          current.total = payload.total ?? null;
        } else {
          current.value = { ...current.value, status: 'failing', error, failingSince: current.value.failingSince ?? now, running: false };
        }
        orca.log(`source ${id.replace(/[\r\n]/g, ' ')}: ${current.value.status} ${current.value.rows.length} rows ${Math.round(result.durationMs)}ms`);
        if (active.get(id) === current) publish();
      } finally {
        inFlight.delete(id);
        // A reload can replace the definition while its old command is still exiting.
        const replacement = active.get(id);
        if (replacement !== current) replacement?.start();
      }
    }
    return current;
  }

  function remove(id: string) {
    const previous = active.get(id);
    if (previous) clearInterval(previous.timer);
    active.delete(id);
  }

  function apply(next: BoardConfig | null, error: string | null) {
    // Unchanged source definitions keep their results and cadence.
    const before = new Set(active.values());
    configError = error;
    config = next;
    const updated = new Map<string, Source<AgentRow>>();
    if (next) {
      for (const name of new Set(next.environments)) {
        updated.set(name, source(`agents/${name}`, [next.orcaCli, 'worktree', 'ps', '--environment', name, '--json'],
          20_000, 15_000, (json, prior, now) => {
            const parsed = parseWorktreePs(json, name);
            return Array.isArray(parsed) ? { rows: trackNeedsInput(prior, parsed, now), warning: agentStateWarning(parsed) } : parsed;
          }, agents.get(name)));
      }
    }
    for (const name of agents.keys()) if (!updated.has(name)) remove(`agents/${name}`);
    agents = updated;
    if (!next?.agentHistoryCli) {
      remove('loops');
      loops = null;
    } else {
      loops = source('loops', [next.agentHistoryCli, '--format', 'json', 'loops', '--limit', '50'], 120_000, 30_000,
        (json, _prior, now) => {
          const rows = parseLoops(json, now);
          return Array.isArray(rows) ? { rows } : rows;
        }, loops);
    }
    if (!next?.ghCli) {
      remove('pulls');
      pulls = null;
    } else {
      pulls = source('pulls', buildPullsArgv({ ghCli: next.ghCli, owners: next.owners }), 180_000, 30_000,
        parsePulls, pulls);
    }
    for (const current of active.values()) if (!before.has(current)) current.start();
    publish();
  }

  async function reload() {
    if (stopped || loading) return;
    loading = true;
    try {
      const setting = await orca.settings.get('configPath');
      if (stopped) return;
      const path = setting === undefined ? defaultPath : setting;
      if (typeof path !== 'string' || !path.trim()) {
        stamp = null;
        const error = 'configPath: expected a non-empty file path';
        if (configError !== error) apply(null, error);
        return;
      }
      const file = fileStamp(path);
      const observed = file === null ? null : `${file}:${path}`;
      if (observed !== null && observed === stamp) return;
      const result = loadConfig(path, validateConfig);
      stamp = observed;
      if (result.ok) apply(result.config, null);
      else {
        const error = `${result.path}: ${result.error}`;
        if (configError !== error) apply(null, error);
      }
    } catch {
      if (stopped) return;
      stamp = null;
      const error = 'configPath: could not read the configuration setting';
      if (configError !== error) apply(null, error);
    } finally {
      loading = false;
    }
  }

  function refresh(): number {
    let count = 0;
    for (const current of active.values()) if (current.start()) count++;
    return count;
  }

  orca.panels.handle('board.state', snapshot);
  orca.panels.handle('board.refresh', () => refresh() ? publish() : snapshot());
  orca.commands.register('board.refresh', () => {
    const count = refresh();
    if (count) publish();
    return `refreshing ${count} sources`;
  });
  orca.commands.register('board.show', async () => {
    const fail = (reason: string) => { orca.log(`show: ${reason}`); return reason; };
    const cli = config?.orcaCli;
    if (!cli) return fail('No valid configuration; open Loop board from the sidebar');
    const listed = await run([cli, 'plugin', 'list', '--json']);
    const listError = commandError(listed);
    if (listError) return fail(`Cannot list plugins: ${listError}`);
    let key: string | undefined;
    try { key = pluginKey(JSON.parse(listed.stdout)); }
    catch { return fail('Plugin list is not valid JSON'); }
    if (!key) return fail('No running Loop board plugin found');
    if (stopped || config?.orcaCli !== cli) return fail('Configuration changed before opening Loop board');
    const error = commandError(await run([cli, 'plugin', 'open', key, '--panel', 'board']));
    if (error) return fail(`Cannot open Loop board: ${error}`);
    orca.log(`show: opened ${key}`);
    return 'Opened Loop board';
  });
  const timer = setInterval(() => void reload(), configEveryMs);
  stopWorker = () => {
    stopped = true;
    clearInterval(timer);
    for (const id of active.keys()) remove(id);
  };
  await reload();
}

export function deactivate() {
  stopWorker?.();
  stopWorker = undefined;
}
