import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { OrcaWorkerApi } from 'orca/worker';
import { defaultRateLimitWarnPercent, loadConfig, validateConfig } from './config.ts';
import type { BoardConfig } from './config.ts';
import { deriveStatus, trackNeedsInput } from './derive.ts';
import { buildFocusArgv, parseFocusResult } from './focus.ts';
import type { FocusResult } from './focus.ts';
import type { AgentKey, AgentRow, BoardModel, CheckoutKey, LoopRow, PullRow, RunStatusRow, RunStatusSource, SourceState } from './protocol.ts';
import { agentsPoll, checkoutKey, deriveRunAttention, freshAt, runStatusPoll, trackRootSilence, trackRunNeeds } from './run-attention.ts';
import { createRunNotifications } from './run-notifications.ts';
import { cataloguePoll, runningRunInfo } from './run-repos.ts';
import { run } from './runner.ts';
import type { RunResult } from './runner.ts';
import { createCloseoutCards, runningLoopCards } from './run-cards.ts';
import { agentStateWarning, parseWorktreePs } from './sources/agents.ts';
import { buildCostsArgv, parseCosts } from './sources/costs.ts';
import type { CostRow } from './sources/costs.ts';
import { buildDefaultBranchesArgv, parseDefaultBranches } from './sources/default-branches.ts';
import type { DefaultBranchRow } from './sources/default-branches.ts';
import { parseLoops } from './sources/loops.ts';
import { buildPullsArgv, classifyPull, parsePulls } from './sources/pulls.ts';
import { buildRateLimitsArgv, isFreshRateLimit, parseRateLimits } from './sources/rate-limits.ts';
import type { RateLimitRow } from './sources/rate-limits.ts';
import { buildRunStatusArgv, parseRunStatus } from './sources/run-status.ts';

declare module 'orca' {
  interface PluginRequests {
    'board.state': { input: Record<string, never>; output: BoardModel };
    'board.refresh': { input: Record<string, never>; output: BoardModel };
    'board.focus': { input: { key: AgentKey }; output: FocusResult };
    'board.dismiss': { input: { key: string }; output: BoardModel };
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
type Source<T> = Active & { argv: string[] | { error: string }; value: SourceState<T>; total: number | null };
type Parse<T> = (json: unknown, previous: SourceState<T>, now: number) => Payload<T> | { error: string };
type PollPlan<T> = { argv: string[]; parse: Parse<T> } | { error: string } | null;
type SourceOptions<T> = {
  retainRows?: boolean;
  settled?: (value: SourceState<T>) => void;
  errorDetail?: (result: RunResult) => string | undefined;
  plan?: () => PollPlan<T>;
};
type CheckoutSource = {
  metadata: Pick<RunStatusSource, 'environment' | 'workspace' | 'path'>;
  source: Source<RunStatusRow>;
};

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
  let costs: Source<CostRow> | null = null;
  let rateLimits: Source<RateLimitRow> | null = null;
  let defaultBranches: Source<DefaultBranchRow> | null = null;
  const closeouts = createCloseoutCards();
  let checkouts = new Map<CheckoutKey, CheckoutSource>();
  const needsSince = new Map<CheckoutKey, Map<string, number>>();
  const observeNotifications = createRunNotifications();
  const active = new Map<string, Active>();
  // Keep this across reloads: a replacement source cannot overlap its old process.
  const inFlight = new Set<string>();

  function runStatusSources(): Record<CheckoutKey, RunStatusSource> {
    return Object.fromEntries([...checkouts].map(([key, { metadata, source }]) => [key, { ...metadata, ...source.value }]));
  }

  function agentSources(): BoardModel['agents'] {
    return Object.fromEntries(Array.from(agents, ([name, source]) => [name, source.value]));
  }

  function snapshot(): BoardModel {
    const now = Date.now();
    const reviewWaitMinutes = config?.reviewWaitMinutes;
    const body: Omit<BoardModel, 'status'> = {
      now, configError,
      agents: agentSources(),
      loops: loops?.value ?? null,
      pulls: pulls && reviewWaitMinutes !== undefined ? {
        ...pulls.value,
        rows: pulls.value.rows.map(row => ({ ...row, ...classifyPull(row, now, reviewWaitMinutes) })),
      } : null,
      pullsTotal: pulls?.total ?? null,
      ...(config?.runStatus && Object.keys(config.runStatus).length > 0 ? { runStatus: runStatusSources() } : {}),
    };
    const closed = closeouts.rows();
    if (body.runStatus || closed.length) body.closeoutCards = closed;
    if (body.runStatus) body.runningCards = runningLoopCards(body, costs?.value.rows ?? []);
    if (costs) {
      const { rows: _rows, ...sourceState } = costs.value;
      body.costs = sourceState;
    }
    const activity = runningRunInfo(body, now);
    if (rateLimits) body.rateLimits = { ...rateLimits.value,
      rows: rateLimits.value.rows.filter(row => isFreshRateLimit(row.sampledAt, now)),
      warnPercent: config?.rateLimitWarnPercent ?? defaultRateLimitWarnPercent, loopRunning: activity.running,
    };
    if (defaultBranches && (activity.repos.length > 0 || defaultBranches.value.running)) {
      const slugs = new Set(activity.repos.map(repo => repo.toLowerCase()));
      body.defaultBranches = { ...defaultBranches.value,
        rows: defaultBranches.value.rows.filter(row => slugs.has(row.repo.toLowerCase())),
      };
    }
    const { needsYou, stalls } = deriveRunAttention(body, needsSince, config ?? {}, now);
    if (body.runStatus || needsYou.length) body.needsYou = needsYou;
    if (body.runStatus || stalls.length) body.stalls = stalls;
    const status = deriveStatus(body, config, now);
    return { ...body, status: { ...status, tooltip: boundedTooltip(status.tooltip) } };
  }

  function publish(): BoardModel {
    closeouts.observe(runStatusSources(), loops?.value.rows ?? [], Date.now());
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

  async function notify(notification: { title: string; body: string }) {
    try {
      await orca.host.call('notifications.show', notification);
    } catch {
      orca.log('desktop notification failed');
    }
  }

  function source<T>(id: string, argv: Source<T>['argv'], everyMs: number, timeoutMs: number,
    parse: Parse<T>,
    previous: Source<T> | null = null, options: SourceOptions<T> = {}): Source<T> {
    if (previous && JSON.stringify(argv) === JSON.stringify(previous.argv)) return previous;
    if (previous) clearInterval(previous.timer);
    const retained = options.retainRows ? previous?.value : undefined;
    const value: SourceState<T> = { status: retained?.status === 'failing' ? 'failing' : 'never',
      rows: retained?.rows ?? [], lastOkAt: retained?.lastOkAt ?? null,
      failingSince: retained?.failingSince ?? null, error: retained?.error ?? null, running: false };
    if (!Array.isArray(argv)) {
      value.status = 'failing';
      value.error = argv.error;
      value.failingSince ??= Date.now();
    }
    const current: Source<T> = {
      argv, total: null, value,
      timer: setInterval(() => current.start(), everyMs),
      start() {
        if (!Array.isArray(argv) || stopped || active.get(id) !== current || inFlight.has(id)) return false;
        const plan = options.plan ? options.plan() : { argv, parse };
        if (plan === null) return false;
        if ('error' in plan) {
          current.value = { ...current.value, status: 'failing', error: plan.error,
            failingSince: current.value.failingSince ?? Date.now(), running: false };
          publish();
          return true;
        }
        inFlight.add(id);
        current.value = { ...current.value, running: true };
        void poll(plan);
        return true;
      },
    };
    active.set(id, current);
    async function poll(plan: { argv: string[]; parse: Parse<T> }) {
      try {
        const result = await run(plan.argv, { timeoutMs });
        const now = Date.now();
        let error = commandError(result);
        if (error !== null) error = options.errorDetail?.(result) ?? error;
        let payload: Payload<T> | undefined;
        if (error === null) {
          let json: unknown;
          try { json = JSON.parse(result.stdout); }
          catch { error = 'output not understood: invalid JSON'; }
          if (error === null) {
            const parsed = plan.parse(json, current.value, now);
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
        const label = id.startsWith('run-status/') ? 'run-status' : id.replace(/[\r\n]/g, ' ');
        orca.log(`source ${label}: ${current.value.status} ${current.value.rows.length} rows ${Math.round(result.durationMs)}ms`);
        if (active.get(id) === current) {
          options.settled?.(current.value);
          publish();
        }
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

  function reconcileRunStatus() {
    const updated = new Map<CheckoutKey, CheckoutSource>();
    const toStart: Source<RunStatusRow>[] = [];
    const prefixes = config?.runStatus;
    const now = Date.now();
    if (prefixes) for (const [environment, agentSource] of agents) {
      const prefix = prefixes[environment];
      if (!Object.hasOwn(prefixes, environment) || !prefix) continue;
      const fresh = freshAt(agentSource.value, now, agentsPoll) !== null;
      for (const agent of agentSource.value.rows) {
        if (!agent.loopRoot) continue;
        const key = checkoutKey(agent);
        const previous = checkouts.get(key);
        if (updated.has(key) || (!fresh && !previous)) continue;
        const path = agent.workspacePath ?? null;
        const argv = buildRunStatusArgv(prefix, path);
        const current = source<RunStatusRow>(`run-status/${key}`, argv, runStatusPoll.everyMs, runStatusPoll.timeoutMs,
          json => {
            const row = parseRunStatus(json);
            return 'error' in row ? row : { rows: [row] };
          }, previous?.source, {
            retainRows: true,
            settled(value) {
              if (value.status !== 'ok' || value.lastOkAt === null || !config) return;
              const row = value.rows[0];
              if (!row) return;
              needsSince.set(key, trackRunNeeds(needsSince.get(key) ?? new Map(), key, row, value.lastOkAt));
              // Needs alerts use the board's checkout/run match. The observation still
              // records non-displayed items, so a later agent transition cannot replay them.
              const runId = row.run?.id;
              const matchesRoot = runId !== undefined && (agents.get(environment)?.value.rows.some(
                agent => agent.loopRoot?.runId === runId && checkoutKey(agent) === key,
              ) ?? false);
              for (const notification of observeNotifications(key, row, matchesRoot, config)) void notify(notification);
              if (defaultBranches?.value.status === 'never') defaultBranches.start();
            },
            errorDetail(result) {
              if (result.exitCode !== 2 || result.timedOut || result.truncated || result.spawnError !== null) return;
              const line = (result.stderr.trim().split(/\r?\n/, 1)[0] ?? '').slice(0, 400);
              let reason = '';
              for (let i = 0; i < line.length; i++) {
                const code = line.charCodeAt(i);
                reason += code <= 0x1f || code === 0x7f ? ' ' : line[i];
              }
              return reason || undefined;
            },
          });
        updated.set(key, { metadata: { environment, path, workspace: agent.workspace }, source: current });
        if (current !== previous?.source) toStart.push(current);
      }
    }
    for (const key of checkouts.keys()) if (!updated.has(key)) {
      remove(`run-status/${key}`);
      needsSince.delete(key);
    }
    checkouts = updated;
    for (const current of toStart) current.start();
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
          agentsPoll.everyMs, agentsPoll.timeoutMs, (json, prior, now) => {
            const parsed = parseWorktreePs(json, name);
            if (!Array.isArray(parsed)) return parsed;
            const rows = trackRootSilence(prior.rows, parsed, prior.status === 'ok' ? prior.lastOkAt : null, now);
            const warning = agentStateWarning(parsed);
            return warning === undefined
              ? { rows: trackNeedsInput(prior.rows, rows, now) }
              : { rows: trackNeedsInput(prior.rows, rows, now), warning };
          }, agents.get(name), { settled: value => { if (value.status === 'ok') reconcileRunStatus(); } }));
      }
    }
    for (const name of agents.keys()) if (!updated.has(name)) remove(`agents/${name}`);
    agents = updated;
    reconcileRunStatus();
    if (!next?.agentHistoryCli) {
      remove('loops');
      loops = null;
    } else {
      loops = source('loops', [next.agentHistoryCli, '--format', 'json', 'loops', '--limit', '50'], cataloguePoll.everyMs, cataloguePoll.timeoutMs,
        (json, _prior, now) => {
          const rows = parseLoops(json, now);
          return Array.isArray(rows) ? { rows } : rows;
        }, loops);
    }
    if (!next?.agentHistoryCli) {
      remove('costs');
      remove('rate-limits');
      costs = null;
      rateLimits = null;
    } else {
      costs = source('costs', buildCostsArgv(next.agentHistoryCli), 300_000, 30_000, json => {
        const rows = parseCosts(json);
        return Array.isArray(rows) ? { rows } : rows;
      }, costs);
      rateLimits = source('rate-limits', buildRateLimitsArgv(next.agentHistoryCli), 300_000, 30_000, (json, _prior, now) => {
        const rows = parseRateLimits(json, now);
        return Array.isArray(rows) ? { rows } : rows;
      }, rateLimits);
    }
    if (!next?.ghCli) {
      remove('pulls');
      pulls = null;
    } else {
      pulls = source('pulls', buildPullsArgv({ ghCli: next.ghCli, owners: next.owners }), 180_000, 30_000,
        parsePulls, pulls);
    }
    const ghCli = next?.ghCli;
    if (!ghCli || !Object.keys(next?.runStatus ?? {}).length) {
      remove('default-branches');
      defaultBranches = null;
    } else {
      defaultBranches = source<DefaultBranchRow>('default-branches', [ghCli], 180_000, 30_000,
        () => ({ error: 'default branches query has no repository batch' }), defaultBranches, {
          plan() {
            const { repos } = runningRunInfo({ agents: agentSources(), loops: null, runStatus: runStatusSources() }, Date.now());
            if (repos.length === 0) return null;
            const argv = buildDefaultBranchesArgv(ghCli, repos);
            if (argv === null) return { error: 'default branch repositories must have owner/name slugs' };
            return { argv, parse(json) {
              const rows = parseDefaultBranches(json, repos);
              return Array.isArray(rows) ? { rows } : rows;
            } };
          },
        });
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
  orca.panels.handle('board.focus', async (input): Promise<FocusResult> => {
    if (stopped || !config || typeof input?.key !== 'string') return { ok: false, error: 'unknown agent' };
    const row = [...agents.values()].flatMap(({ value }) => value.status === 'ok' ? value.rows : [])
      .find(agent => agent.key === input.key);
    const argv = buildFocusArgv(config.orcaCli, row);
    return Array.isArray(argv) ? parseFocusResult(await run(argv, { timeoutMs: 10_000 })) : { ok: false, error: argv.error };
  });
  orca.panels.handle('board.dismiss', input => {
    if (stopped || typeof input?.key !== 'string') return snapshot();
    closeouts.dismiss(input.key);
    return publish();
  });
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
