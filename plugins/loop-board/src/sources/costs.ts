import { parseDateTime } from '../time.ts';

export type CostRow = { cwd: string; pricedCostUsd: number | null; lastEventAt: number | null };

export function buildCostsArgv(agentHistoryCli: string): string[] {
  return [agentHistoryCli, '--format', 'json', 'ps', '--all'];
}

export function parseCosts(raw: unknown): CostRow[] | { error: string } {
  if (!Array.isArray(raw)) return { error: '$: expected array' };
  const rows: CostRow[] = [];
  for (const [index, value] of raw.entries()) {
    const path = `$[${index}]`;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return { error: `${path}: expected object` };
    }
    const { cwd, priced_cost_usd: price, last_event_at: event } = value as Record<string, unknown>;
    if (cwd == null) continue; // A session without a reported directory cannot match a workspace.
    if (typeof cwd !== 'string') return { error: `${path}.cwd: expected string or null` };
    if (price != null && (typeof price !== 'number' || !Number.isFinite(price))) {
      return { error: `${path}.priced_cost_usd: expected finite number or null` };
    }
    const lastEventAt = typeof event === 'string' ? parseDateTime(event) : null;
    if (event != null && lastEventAt === null) {
      return { error: `${path}.last_event_at: expected ISO 8601 date/time or null` };
    }
    rows.push({ cwd, pricedCostUsd: price ?? null, lastEventAt });
  }
  return rows;
}

export function pricedCostFor(rows: readonly CostRow[], workspacePath: string | undefined): number | null {
  if (workspacePath === undefined) return null;
  let latest: CostRow | undefined;
  for (const row of rows) {
    if (row.cwd !== workspacePath) continue;
    // Unknown activity sorts last. Keep reader order if neither row is newer.
    if (!latest || (row.lastEventAt !== null && (latest.lastEventAt === null || row.lastEventAt > latest.lastEventAt))) {
      latest = row;
    }
  }
  return latest?.pricedCostUsd ?? null;
}
