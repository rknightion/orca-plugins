import { parseDateTime } from '../time.ts';

export type RateLimitRow = {
  agent: string;
  limitId: string | null;
  windowKind: string;
  usedPercent: number | null;
  resetsAt: number | null;
  planType: string | null;
  windowMinutes: number | null;
  sampledAt: number;
};

const query = `SELECT DISTINCT ON (agent, limit_id, window_kind)
  agent, limit_id, window_kind, used_percent, resets_at, plan_type, window_minutes, ts
FROM ah.rate_limit_sample
WHERE ts >= now() - interval '6 hours'
ORDER BY agent, limit_id, window_kind, ts DESC, id DESC`;
const maxAgeMs = 6 * 60 * 60_000;

export function buildRateLimitsArgv(agentHistoryCli: string): string[] {
  return [agentHistoryCli, '--format', 'json', 'sql', query];
}

export function isFreshRateLimit(sampledAt: number, now: number): boolean {
  return now - sampledAt <= maxAgeMs;
}

class InvalidRateLimitOutput extends Error {}

function invalid(path: string, expected: string): never {
  throw new InvalidRateLimitOutput(`${path}: expected ${expected}`);
}

function text(value: unknown, path: string): string {
  if (typeof value !== 'string') invalid(path, 'string');
  return value;
}

function timestamp(value: unknown, path: string): number {
  const ms = typeof value === 'string' ? parseDateTime(value) : null;
  if (ms === null) invalid(path, 'valid date/time');
  return ms;
}

function percent(value: unknown, path: string): number {
  // The SQL reader serialises PostgreSQL numeric values as decimal strings.
  const decimal = /^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i;
  const number = typeof value === 'string' && decimal.test(value) ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number) || number < 0) {
    invalid(path, 'non-negative finite percentage or null');
  }
  return number;
}

function minutes(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    invalid(path, 'non-negative integer or null');
  }
  return value;
}

export function parseRateLimits(raw: unknown, now: number): RateLimitRow[] | { error: string } {
  if (!Array.isArray(raw)) return { error: '$: expected array' };
  const rows: RateLimitRow[] = [];
  try {
    for (const [index, value] of raw.entries()) {
      const at = `$[${index}]`;
      if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid(at, 'object');
      const row = value as Record<string, unknown>;
      const sampledAt = timestamp(row.ts, `${at}.ts`);
      if (!isFreshRateLimit(sampledAt, now)) continue;
      rows.push({
        agent: text(row.agent, `${at}.agent`),
        limitId: row.limit_id === null ? null : text(row.limit_id, `${at}.limit_id`),
        windowKind: text(row.window_kind, `${at}.window_kind`),
        usedPercent: row.used_percent === null ? null : percent(row.used_percent, `${at}.used_percent`),
        resetsAt: row.resets_at === null ? null : timestamp(row.resets_at, `${at}.resets_at`),
        planType: row.plan_type === null ? null : text(row.plan_type, `${at}.plan_type`),
        windowMinutes: row.window_minutes === null ? null : minutes(row.window_minutes, `${at}.window_minutes`),
        sampledAt,
      });
    }
  } catch (error) {
    if (!(error instanceof InvalidRateLimitOutput)) throw error;
    return { error: error.message };
  }
  return rows;
}

export function rateLimitTone(row: RateLimitRow, warnPercent: number, loopRunning: boolean): 'neutral' | 'warning' | 'danger' {
  if (!loopRunning || row.usedPercent === null) return 'neutral';
  if (row.usedPercent >= 95) return 'danger';
  return row.usedPercent >= warnPercent ? 'warning' : 'neutral';
}
