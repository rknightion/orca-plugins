import type { LoopRow } from '../protocol.ts';

const RECENT_MS = 12 * 60 * 60 * 1000;
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function nonNegative(value: unknown, path: string, integer = true): number {
  if (typeof value !== 'number' || value < 0 || !(integer ? Number.isSafeInteger(value) : Number.isFinite(value))) {
    throw new Error(`${path}: expected non-negative ${integer ? 'safe integer' : 'finite number'}`);
  }
  return value;
}

function parseRow(value: unknown, index: number): LoopRow {
  const path = `$[${index}]`;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${path}: expected object`);
  const row = value as Record<string, unknown>;
  const id = nonNegative(row.loop_run_id, `${path}.loop_run_id`);
  const status = row.status;
  if (status !== 'running' && status !== 'finished' && status !== 'stale') {
    throw new Error(`${path}.status: expected running, finished or stale`);
  }
  const repo = row.repo_slug;
  if (typeof repo !== 'string') throw new Error(`${path}.repo_slug: expected string`);
  const launch = row.launch_ts;
  const launchedAt = typeof launch === 'string' && ISO_WITH_ZONE.test(launch) ? Date.parse(launch) : NaN;
  if (!Number.isFinite(launchedAt)) throw new Error(`${path}.launch_ts: expected ISO 8601 timestamp with offset`);
  return {
    id, status, repo, launchedAt,
    wallSeconds: nonNegative(row.wall_s, `${path}.wall_s`, false),
    lanes: nonNegative(row.lanes, `${path}.lanes`),
    commits: nonNegative(row.commits, `${path}.commits`),
    toolErrors: nonNegative(row.tool_errors, `${path}.tool_errors`),
  };
}

export function parseLoops(json: unknown, now: number): LoopRow[] | { error: string } {
  if (!Array.isArray(json)) return { error: '$: expected array' };
  try {
    return json.map(parseRow).filter((row) => {
      if (row.status === 'running') return true;
      const finishedAt = row.launchedAt + row.wallSeconds * 1000;
      return finishedAt >= now - RECENT_MS && finishedAt <= now;
    }).sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || b.launchedAt - a.launchedAt);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return { error: error.message };
  }
}
