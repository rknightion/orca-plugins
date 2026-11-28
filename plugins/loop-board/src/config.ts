import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const runAttentionDefaults = {
  needsYouRedMinutes: 30, wakeGraceMinutes: 10, noMergeWarnHours: 2.5, silentMinutes: 45,
};

export type RunAttentionConfig = Partial<typeof runAttentionDefaults>;

export type NotificationConfig = { notifyLoopDone: boolean; notifyNeedsYou: boolean };
export const defaultRateLimitWarnPercent = 80;

export type BoardConfig = RunAttentionConfig & NotificationConfig & {
  orcaCli: string;
  environments: string[];
  agentHistoryCli?: string;
  ghCli?: string;
  runStatus?: Record<string, string[]>;
  rateLimitWarnPercent?: number;
  owners: string[];
  reviewWaitMinutes: number;
  blockedAfterSeconds: number;
};

type ConfigError = { error: string };

export function loadConfig<T>(path: string, validate: (raw: unknown) => T | ConfigError):
  { ok: true; config: T; mtimeMs: number } | { ok: false; error: string; path: string } {
  const expanded = path === '~' ? homedir() : path.startsWith('~/') ? join(homedir(), path.slice(2)) : path;
  const fail = (error: string) => ({ ok: false as const, error, path: expanded });
  let text: string;
  let mtimeMs: number;
  try {
    // Inspect the same open file we will read. Non-blocking open lets us refuse a FIFO.
    const fd = openSync(expanded, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile()) return fail('not a regular file');
      if (stat.uid !== process.getuid?.()) return fail('file is not owned by the current user');
      if (stat.mode & 0o022) return fail('file is group- or world-writable');
      text = readFileSync(fd, 'utf8');
      mtimeMs = stat.mtimeMs;
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    return fail(`cannot read file: ${error instanceof Error ? error.message : String(error)}`);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail('$: invalid JSON');
  }
  const result = validate(raw);
  if (typeof result === 'object' && result !== null && 'error' in result && typeof result.error === 'string') {
    return fail(result.error);
  }
  // The validator reserves the error shape for failure; any remaining result is T.
  return { ok: true, config: result as T, mtimeMs };
}

const keys = new Set([
  'orcaCli', 'environments', 'agentHistoryCli', 'ghCli', 'owners', 'reviewWaitMinutes', 'blockedAfterSeconds',
  'runStatus', 'notifyLoopDone', 'notifyNeedsYou', 'rateLimitWarnPercent', ...Object.keys(runAttentionDefaults),
]);

function requiredString(value: unknown, path: string): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) {
    throw new Error(`${path}: expected non-empty string without NUL`);
  }
  return value;
}

function stringList(value: unknown, path: string, nonEmpty = false): string[] {
  if (!Array.isArray(value) || (nonEmpty && value.length === 0)) {
    throw new Error(`${path}: expected ${nonEmpty ? 'non-empty ' : ''}array`);
  }
  return Array.from(value, (entry, index) => requiredString(entry, `${path}[${index}]`));
}

function boundedNumber(value: unknown, path: string, min: number, max: number, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${path}: expected number between ${min} and ${max}`);
  }
  return value;
}

function notificationOption(value: unknown, path: string): boolean {
  if (value === undefined) return true;
  if (typeof value !== 'boolean') throw new Error(`${path}: expected boolean`);
  return value;
}

export function validateConfig(raw: unknown): BoardConfig | ConfigError {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { error: '$: expected object' };
  const values = raw as Record<string, unknown>;
  for (const key of Object.keys(values)) {
    if (!keys.has(key)) return { error: `$.${key}: unknown key` };
  }
  try {
    const orcaCli = requiredString(values.orcaCli, '$.orcaCli');
    const environments = stringList(values.environments, '$.environments', true);
    const owners = stringList(values.owners, '$.owners');
    const config: BoardConfig = {
      orcaCli, environments, owners,
      reviewWaitMinutes: boundedNumber(values.reviewWaitMinutes, '$.reviewWaitMinutes', 1, 1440, 20),
      blockedAfterSeconds: boundedNumber(values.blockedAfterSeconds, '$.blockedAfterSeconds', 10, 3600, 60),
      notifyLoopDone: notificationOption(values.notifyLoopDone, '$.notifyLoopDone'),
      notifyNeedsYou: notificationOption(values.notifyNeedsYou, '$.notifyNeedsYou'),
    };
    if (values.agentHistoryCli !== undefined) config.agentHistoryCli = requiredString(values.agentHistoryCli, '$.agentHistoryCli');
    if (values.ghCli !== undefined) config.ghCli = requiredString(values.ghCli, '$.ghCli');
    if (values.rateLimitWarnPercent !== undefined) {
      config.rateLimitWarnPercent = boundedNumber(values.rateLimitWarnPercent, '$.rateLimitWarnPercent', 0, 100, defaultRateLimitWarnPercent);
    }
    if (values.runStatus !== undefined) {
      if (values.runStatus === null || typeof values.runStatus !== 'object' || Array.isArray(values.runStatus)) {
        throw new Error('$.runStatus: expected object keyed by environment name');
      }
      config.runStatus = Object.fromEntries(Object.entries(values.runStatus).map(([name, prefix]) => {
        const path = `$.runStatus.${name}`;
        if (!environments.includes(name)) throw new Error(`${path}: environment is not configured`);
        return [name, stringList(prefix, path, true)];
      }));
    }
    for (const [key, min, max] of [['needsYouRedMinutes', 1, 1440], ['wakeGraceMinutes', 0, 1440],
      ['noMergeWarnHours', 0.01, 3], ['silentMinutes', 1, 1440]] as const) {
      if (values[key] !== undefined) config[key] = boundedNumber(values[key], `$.${key}`, min, max, runAttentionDefaults[key]);
    }
    return config;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return { error: error.message };
  }
}
