import type { OrcaWorkerApi } from 'orca/worker';
import { createScheduler } from './checks.ts';
import { configMtime, defaultConfigPath, loadConfig, validateConfig } from './config.ts';
import type { Config } from './config.ts';
import { deriveStatus } from './derive.ts';
import type { DriftModel } from './protocol.ts';
import { run } from './runner.ts';
import type { RunResult } from './runner.ts';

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
  const time = lines.pop()!;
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
  let path: string | undefined;
  let mtimeMs: number | undefined;
  let stopped = false;
  let polling = false;
  const initialNow = Date.now();
  let model: DriftModel = { checks: [], configError: null, now: initialNow,
    status: { text: 'drift …', tone: 'neutral', tooltip: 'Drift light' } };
  const scheduler = createScheduler(publish, line => { if (!stopped) orca.log(line); });

  function publish() {
    if (stopped) return;
    const now = Date.now();
    const checks = scheduler.states();
    const status = deriveStatus(checks, configError, now);
    model = { checks, configError, now, status };
    void orca.host.call('statusBar.update', { id: 'drift', ...status, tooltip: statusBarTooltip(status.tooltip) })
      .catch(() => { if (!stopped) orca.log('status bar update failed'); });
    orca.panels.post('drift.changed', model);
  }

  function refuse(error: string) {
    config = null;
    mtimeMs = undefined;
    scheduler.clear();
    if (configError === error) return;
    configError = error;
    publish();
  }

  async function reload(starting = false) {
    if (stopped || polling) return;
    polling = true;
    try {
      let setting: unknown;
      try {
        setting = await orca.settings.get('configPath');
      } catch {
        if (!stopped) refuse(`${path ?? defaultConfigPath}: cannot read configPath setting`);
        return;
      }
      if (stopped) return;
      const next = typeof setting === 'string' ? setting : defaultConfigPath;
      if (config && next === path && configMtime(next) === mtimeMs) return;
      path = next;
      const loaded = loadConfig(next, validateConfig);
      if (!loaded.ok) {
        refuse(`${loaded.path || '(empty configPath)'}: ${loaded.error}`);
        return;
      }
      config = loaded.config;
      mtimeMs = loaded.mtimeMs;
      configError = null;
      scheduler.replace(config, starting);
      publish();
    } finally {
      polling = false;
    }
  }

  orca.panels.handle('drift.state', () => model);
  orca.panels.handle('drift.run', input => {
    const id = input?.id;
    if (id === undefined || typeof id === 'string') scheduler.runNow(id);
    return model;
  });
  orca.commands.register('drift.runAll', () => `started ${scheduler.runNow()} checks`);
  orca.commands.register('drift.show', async () => {
    function answer(message: string) {
      const line = `show: ${message}`;
      orca.log(line);
      return line;
    }
    if (!config) return answer('no valid configuration');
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

  const configTimer = setInterval(() => { void reload(); }, 60_000);
  cleanup = () => {
    stopped = true;
    clearInterval(configTimer);
    scheduler.clear();
  };
  await reload(true);
}
