import { closeSync, constants, fstatSync, openSync, readFileSync, statSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const defaultConfigPath = '~/.config/orca-plugins/drift-light.json';

export type CheckConfig = {
  id: string;
  label: string;
  argv: string[];
  everyMinutes: number;
  timeoutSeconds: number;
  okExitCodes: number[];
  driftExitCodes: number[];
  driftIfOutputContains?: string;
  group?: string;
  fix?: string;
};
export type Config = { orcaCli: string; concurrency: number; checks: CheckConfig[] };

function expand(path: string) {
  return path === '~' ? homedir() : path.startsWith('~/') ? join(homedir(), path.slice(2)) : path;
}

export function checkFile(file: { uid: number; mode: number }, uid = process.getuid?.()): string | null {
  if (uid === undefined || file.uid !== uid) return 'file owner must be the current user';
  if (file.mode & 0o022) return 'file must not be group- or world-writable';
  return null;
}

function assertSafeFile(stat: Stats) {
  if (!stat.isFile()) throw new Error('configuration must be a regular file');
  const error = checkFile(stat);
  if (error) throw new Error(error);
}

export function configMtime(path: string): number | null {
  try {
    const stat = statSync(expand(path));
    assertSafeFile(stat);
    return stat.mtimeMs;
  } catch {
    return null;
  }
}

export function loadConfig<T>(path: string, validate: (raw: unknown) => T | { error: string }):
  { ok: true; config: T; mtimeMs: number } | { ok: false; error: string; path: string } {
  path = expand(path);
  try {
    // Check the open file, not an earlier path lookup that might describe another file.
    const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      assertSafeFile(stat);
      const text = readFileSync(fd, 'utf8');
      let raw: unknown;
      try { raw = JSON.parse(text); } catch { return { ok: false, path, error: '$: invalid JSON' }; }
      const value = validate(raw);
      if (value && typeof value === 'object' && 'error' in value && typeof value.error === 'string') {
        return { ok: false, path, error: value.error };
      }
      return { ok: true, config: value as T, mtimeMs: stat.mtimeMs };
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    return { ok: false, path, error: error instanceof Error ? error.message : String(error) };
  }
}

function invalid(path: string, detail: string): never {
  throw new Error(`${path}: ${detail}`);
}

function object(value: unknown, path: string, keys: string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid(path, 'expected an object');
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) invalid(`${path}.${key}`, 'unknown key');
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, path: string): string {
  if (typeof value !== 'string' || !value.trim()) invalid(path, 'expected a non-empty string');
  return value;
}

function number(value: unknown, path: string, min: number, max: number, integer = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max ||
      (integer && !Number.isInteger(value))) invalid(path, `expected ${integer ? 'an integer' : 'a number'} from ${min} to ${max}`);
  return value;
}

function exitCodes(value: unknown, path: string): number[] {
  if (!Array.isArray(value)) invalid(path, 'expected an array of exit codes');
  return value.map((code: unknown, i) => {
    if (typeof code !== 'number' || !Number.isSafeInteger(code)) invalid(`${path}[${i}]`, 'expected an integer');
    return code;
  });
}

export function validateConfig(raw: unknown): Config | { error: string } {
  try {
    const { orcaCli, concurrency = 2, checks } = object(raw, '$', ['orcaCli', 'concurrency', 'checks']);
    const cli = text(orcaCli, '$.orcaCli');
    if (cli.includes('\0')) invalid('$.orcaCli', 'cannot contain NUL');
    const slots = number(concurrency, '$.concurrency', 1, 4, true);
    if (!Array.isArray(checks)) invalid('$.checks', 'expected an array');
    const ids = new Set<string>();
    const definitions = checks.map((rawCheck: unknown, i): CheckConfig => {
      const path = `$.checks[${i}]`;
      const { id, label, argv, everyMinutes = 60, timeoutSeconds = 300, okExitCodes = [0], driftExitCodes = [1],
        driftIfOutputContains, group, fix } = object(rawCheck, path, ['id', 'label', 'argv', 'everyMinutes', 'timeoutSeconds',
        'okExitCodes', 'driftExitCodes', 'driftIfOutputContains', 'group', 'fix']);
      const key = text(id, `${path}.id`);
      if (ids.has(key)) invalid(`${path}.id`, 'duplicate id');
      ids.add(key);
      if (!Array.isArray(argv) || argv.length === 0) invalid(`${path}.argv`, 'expected non-empty argv');
      const args = argv.map((arg: unknown, j) => {
        if (typeof arg !== 'string' || arg.includes('\0') || (j === 0 && !arg.trim())) {
          invalid(`${path}.argv[${j}]`, j === 0 ? 'expected a non-empty executable without NUL' : 'expected a string without NUL');
        }
        return arg;
      });
      const check: CheckConfig = {
        id: key, label: text(label, `${path}.label`), argv: args,
        everyMinutes: number(everyMinutes, `${path}.everyMinutes`, 5, 1440),
        timeoutSeconds: number(timeoutSeconds, `${path}.timeoutSeconds`, 5, 3600),
        okExitCodes: exitCodes(okExitCodes, `${path}.okExitCodes`),
        driftExitCodes: exitCodes(driftExitCodes, `${path}.driftExitCodes`),
      };
      if (driftIfOutputContains !== undefined) {
        if (typeof driftIfOutputContains !== 'string') invalid(`${path}.driftIfOutputContains`, 'expected a string');
        check.driftIfOutputContains = driftIfOutputContains;
      }
      if (group !== undefined) {
        if (typeof group !== 'string') invalid(`${path}.group`, 'expected a string');
        check.group = group;
      }
      if (fix !== undefined) {
        if (typeof fix !== 'string' || fix.length > 600 || [...fix].length > 300) {
          invalid(`${path}.fix`, 'expected a string of at most 300 characters');
        }
        check.fix = fix;
      }
      return check;
    });
    return { orcaCli: cli, concurrency: slots, checks: definitions };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
