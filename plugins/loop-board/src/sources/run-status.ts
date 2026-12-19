import { posix } from 'node:path';
import type { RunStatusRow } from '../protocol.ts';
import { parseDateTime } from '../time.ts';

function invalid(path: string, expected: string): never {
  throw new Error(`${path}: expected ${expected}`);
}

function object(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid(path, 'object');
  return value as Record<string, unknown>;
}

function string(value: unknown, path: string): string {
  if (typeof value !== 'string') invalid(path, 'string');
  return value;
}

function nullableString(value: unknown, path: string): string | null {
  return value === null ? null : string(value, path);
}

function absolute(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('/') && !value.includes('\0');
}

function pathString(value: unknown, path: string): string {
  if (!absolute(value)) invalid(path, 'absolute path without NUL');
  return value;
}

function timestamp(value: unknown, path: string): number | null {
  if (value === null) return null;
  const time = typeof value === 'string' ? parseDateTime(value) : null;
  if (time === null) invalid(path, 'ISO 8601 date/time or null');
  return time;
}

function boolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') invalid(path, 'boolean');
  return value;
}

function list<T>(value: unknown, path: string, read: (entry: unknown, at: string) => T): T[] {
  if (!Array.isArray(value)) invalid(path, 'array');
  return Array.from(value, (entry, i) => read(entry, `${path}[${i}]`));
}

function parseRun(value: unknown): RunStatusRow['run'] {
  if (value === null) return null;
  const run = object(value, '$.run');
  const id = string(run.id, '$.run.id');
  if (!/^run-\d{8}-\d+$/.test(id)) invalid('$.run.id', 'run-YYYYMMDD-n');
  if (run.protocol !== 'v5' && run.protocol !== 'v5.5' && run.protocol !== null) {
    invalid('$.run.protocol', 'v5, v5.5 or null');
  }
  const closeout = run.closeout === null ? null : object(run.closeout, '$.run.closeout');
  return {
    id, dir: pathString(run.dir, '$.run.dir'), protocol: run.protocol,
    startedAt: timestamp(run.startedAt, '$.run.startedAt'), unattended: boolean(run.unattended, '$.run.unattended'),
    closed: boolean(run.closed, '$.run.closed'),
    needsYou: list(run.needsYou, '$.run.needsYou', (item, at) => {
      const { lane, pr, what } = object(item, at);
      if (pr !== null && (typeof pr !== 'number' || !Number.isSafeInteger(pr) || pr < 0)) {
        invalid(`${at}.pr`, 'non-negative integer or null');
      }
      return { lane: nullableString(lane, `${at}.lane`), pr, what: string(what, `${at}.what`) };
    }),
    needsYouAt: timestamp(run.needsYouAt, '$.run.needsYouAt'),
    parked: list(run.parked, '$.run.parked', (item, at) => ({ title: string(object(item, at).title, `${at}.title`) })),
    closeout: closeout === null ? null : {
      landed: list(closeout.landed, '$.run.closeout.landed', string),
      parked: list(closeout.parked, '$.run.closeout.parked', string),
      decisions: list(closeout.decisions, '$.run.closeout.decisions', string),
    },
    lastMergedAt: timestamp(run.lastMergedAt, '$.run.lastMergedAt'),
  };
}

export function parseRunStatus(value: unknown): RunStatusRow | { error: string } {
  try {
    const data = object(value, '$');
    if (data.version !== 1) invalid('$.version', 'run-status version 1');
    const checkout = pathString(data.checkout, '$.checkout');
    const repo = nullableString(data.repo, '$.repo');
    if (repo !== null && !/^[^/\s]+\/[^/\s]+$/.test(repo)) invalid('$.repo', 'owner/name or null');
    return { version: 1, checkout, repo, run: parseRun(data.run) };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return { error: error.message };
  }
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function buildRunStatusArgv(prefix: string[], path: string | null): string[] | { error: string } {
  if (!absolute(path)) return { error: 'run-status needs an absolute workspace path without NUL' };
  const exe = prefix[0];
  if (exe === undefined || posix.basename(exe) !== 'ssh') return [...prefix, path];
  // OpenSSH joins the remote command arguments for the login shell. Only the appended
  // path is untrusted here; the configuration owner supplies the rest of the command.
  if (hasControlChar(path)) return { error: 'SSH workspace path contains a control character' };
  const word = /^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`;
  return [...prefix, word];
}
