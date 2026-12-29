import { isDeepStrictEqual } from 'node:util';
import type { OrcaWorkerApi } from 'orca/worker';
import { acknowledgementKey, failureFingerprint, restoreAcknowledgements } from './acknowledgements.ts';
import type { Acknowledgement } from './acknowledgements.ts';
import { createScheduler } from './checks.ts';
import { configMtime, loadConfig, validateConfig } from './config.ts';
import type { Config } from './config.ts';
import { deriveStatus } from './derive.ts';
import { appendHistory, historyKey, restoreHistory } from './history.ts';
import { defaultConfigPath } from './protocol.ts';
import type { DriftModel, HistoryRow } from './protocol.ts';
import { run } from './runner.ts';
import type { RunResult } from './runner.ts';
import { serialStorage } from './storage.ts';

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function runningKey(stdout: string): string | null {
  const plugins = record(record(JSON.parse(stdout))?.result)?.plugins;
  if (!Array.isArray(plugins)) throw new Error('missing result.plugins');
  let fallback: string | null = null;
  for (const item of plugins) {
    const plugin = record(item);
    if (typeof plugin?.pluginKey !== 'string' || !plugin.pluginKey.endsWith('.drift-light') ||
        plugin.status !== 'running') continue;
    if (plugin.isDev === false) return plugin.pluginKey;
    fallback ??= plugin.pluginKey;
  }
  return fallback;
}

function commandFailure(result: RunResult): string | null {
  if (result.timedOut) return 'timed out';
  if (result.spawnError !== null) return 'could not start Orca CLI';
  if (result.exitCode !== 0) return result.signal || `exit ${result.exitCode}`;
  return null;
}

function statusBarTooltip(tooltip: string) {
  const limit = 256; // Orca's statusBar.update schema limit (UTF-16 code units).
  if (tooltip.length <= limit) return tooltip;
  const lines = tooltip.split('\n');
  const time = lines.pop() ?? '';
  let budget = limit - time.length - lines.length;
  function shorten(line: string, max: number) {
    return line.length <= max ? line : `${line.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
  }
  if (budget < lines.length) return `${shorten(lines.join('\n'), limit - time.length - 1)}\n${time}`;
  const bounded = lines.map((line, i) => {
    const prefix = shorten(line, Math.floor(budget / (lines.length - i)));
    budget -= prefix.length;
    return prefix;
  });
  return [...bounded, time].join('\n');
}

let cleanup: (() => void) | undefined;

export function deactivate() {
  cleanup?.();
  cleanup = undefined;
}

export default async function activate(orca: OrcaWorkerApi) {
  let config: Config | null = null;
  let configError: string | null = null;
  let lastConfigPath: string | undefined;
  let mtimeMs: number | undefined;
  let stopped = false;
  let reloading: Promise<void> | undefined;
  let configTimer: ReturnType<typeof setInterval> | undefined;
  let acknowledgements = new Map<string, Acknowledgement>();
  let history = new Map<string, HistoryRow[]>();
  const storage = serialStorage(orca.storage);
  const initialNow = Date.now();
  let model: DriftModel = { checks: [], configError: null, now: initialNow,
    status: { text: 'drift …', tone: 'neutral', tooltip: 'Drift light' } };
  const scheduler = createScheduler(publish, line => { if (!stopped) orca.log(line); }, (id, row) => {
    history.set(id, appendHistory(history.get(id) ?? [], row));
    saveHistory();
  });

  function saveHistory() {
    void storage.set(historyKey, Array.from(history, ([id, rows]) => ({ id, rows }))).catch(() => {
      if (!stopped) orca.log('could not save drift history');
    });
  }

  function retainHistory(ids: ReadonlySet<string>) {
    const before = history.size;
    for (const id of history.keys()) if (!ids.has(id)) history.delete(id);
    if (history.size !== before) saveHistory();
  }

  function saveAcknowledgements() {
    return storage.set(acknowledgementKey, [...acknowledgements.values()]).catch(() => {
      if (!stopped) orca.log('could not save drift acknowledgements');
    });
  }

  function publish() {
    if (stopped) return;
    const now = Date.now();
    let cleared = false;
    const checks = scheduler.states().map(state => {
      const rows = history.get(state.id);
      const check = rows ? { ...state, history: rows } : state;
      const fingerprint = failureFingerprint(check);
      const ack = acknowledgements.get(check.id);
      // Restored records are pending until the first completed result confirms or clears them.
      if (ack && check.result !== 'never-run' && fingerprint !== ack.fingerprint) {
        acknowledgements.delete(check.id);
        cleared = true;
      }
      if (!fingerprint) return check;
      return fingerprint === ack?.fingerprint ? { ...check, fingerprint, acknowledged: true } : { ...check, fingerprint };
    });
    if (cleared) void saveAcknowledgements();
    const status = deriveStatus(checks, configError, now);
    model = { checks, configError, now, status };
    void orca.host.call('statusBar.update', { id: 'drift', ...status, tooltip: statusBarTooltip(status.tooltip) })
      .catch(() => { if (!stopped) orca.log('status bar update failed'); });
    orca.panels.post('drift.changed', model);
  }

  function refuse(error: string) {
    if (acknowledgements.size) {
      acknowledgements.clear();
      void saveAcknowledgements();
    }
    config = null;
    mtimeMs = undefined;
    scheduler.clear();
    if (configError === error) return;
    configError = error;
    publish();
  }

  async function readConfig(starting: boolean) {
    let setting: unknown;
    try {
      setting = await orca.settings.get('configPath');
    } catch {
      if (!stopped) refuse(`${lastConfigPath ?? defaultConfigPath}: cannot read configPath setting`);
      return;
    }
    if (stopped) return;
    const next = typeof setting === 'string' ? setting : defaultConfigPath;
    if (config && next === lastConfigPath && configMtime(next) === mtimeMs) return;
    const loaded = loadConfig(next, validateConfig);
    if (!loaded.ok) {
      refuse(`${loaded.path || '(empty configPath)'}: ${loaded.error}`);
      return;
    }
    const pathChanged = lastConfigPath !== undefined && next !== lastConfigPath;
    if (acknowledgements.size) {
      const before = acknowledgements.size;
      const previous = new Map(config?.checks.map(check => [check.id, check]));
      const retained = new Set(loaded.config.checks.filter(check =>
        !pathChanged && (!config || isDeepStrictEqual(previous.get(check.id), check))).map(check => check.id));
      for (const id of acknowledgements.keys()) {
        if (!retained.has(id)) acknowledgements.delete(id);
      }
      if (before !== acknowledgements.size) void saveAcknowledgements();
    }
    retainHistory(pathChanged ? new Set() : new Set(loaded.config.checks.map(check => check.id)));
    lastConfigPath = next;
    config = loaded.config;
    mtimeMs = loaded.mtimeMs;
    configError = null;
    scheduler.replace(config, starting);
    publish();
  }

  function reload(starting = false) {
    if (stopped) return;
    reloading ??= readConfig(starting).finally(() => { reloading = undefined; });
    return reloading;
  }

  orca.panels.handle('drift.state', () => model);
  orca.panels.handle('drift.reload', async () => {
    if (configError !== null) await reload();
    return model;
  });
  orca.panels.handle('drift.run', input => {
    const id = input?.id;
    if (id === undefined || typeof id === 'string') scheduler.runNow(id);
    return model;
  });
  orca.panels.handle('drift.acknowledge', async input => {
    if (stopped || typeof input?.id !== 'string' || typeof input.fingerprint !== 'string' ||
        typeof input.acknowledged !== 'boolean') return model;
    const check = model.checks.find(check => check.id === input.id);
    if (!check || check.fingerprint !== input.fingerprint || Boolean(check.acknowledged) === input.acknowledged) return model;
    if (input.acknowledged) {
      acknowledgements.set(check.id, { id: check.id, fingerprint: input.fingerprint, at: Date.now() });
    } else {
      acknowledgements.delete(check.id);
    }
    const saved = saveAcknowledgements();
    publish();
    await saved;
    return model;
  });
  orca.commands.register('drift.runAll', () => `started ${scheduler.runNow()} checks`);
  orca.commands.register('drift.show', async () => {
    function answer(message: string) {
      const line = `show: ${message}`;
      orca.log(line);
      return line;
    }
    if (!config) {
      return answer(`no valid configuration. Create or fix ${defaultConfigPath}, or choose Configuration file in the plugin settings.`);
    }
    const { orcaCli } = config;
    const listed = await run([orcaCli, 'plugin', 'list', '--json']);
    const listError = commandFailure(listed);
    if (listError) return answer(`plugin list failed: ${listError}`);
    let key: string | null;
    try { key = runningKey(listed.stdout); } catch { return answer('plugin list output not understood'); }
    if (!key) return answer('no running drift-light plugin found');
    const opened = await run([orcaCli, 'plugin', 'open', key, '--panel', 'drift']);
    const openError = commandFailure(opened);
    return answer(openError ? `plugin open failed: ${openError}` : `opened ${key}`);
  });

  cleanup = () => {
    stopped = true;
    clearInterval(configTimer);
    scheduler.clear();
  };
  await Promise.all([
    storage.get(acknowledgementKey).then(value => { acknowledgements = restoreAcknowledgements(value); }).catch(() => {
      if (!stopped) orca.log('could not read drift acknowledgements');
    }),
    storage.get(historyKey).then(value => { history = restoreHistory(value); }).catch(() => {
      if (!stopped) orca.log('could not read drift history');
    }),
  ]);
  await reload(true);
  if (!stopped) configTimer = setInterval(() => { void reload(); }, 60_000);
}
