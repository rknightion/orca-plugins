import type { HistoryRow } from './protocol.ts';

export const historyKey = 'drift.history';
const limit = 24;

export function appendHistory(rows: readonly HistoryRow[], completed: HistoryRow): HistoryRow[] {
  return [...rows.slice(1 - limit), completed];
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function restoreHistory(value: unknown): Map<string, HistoryRow[]> {
  const history = new Map<string, HistoryRow[]>();
  if (!Array.isArray(value)) return history;
  for (const item of value as unknown[]) {
    const { id, rows } = record(item) ?? {};
    if (typeof id !== 'string' || !id.trim() || !Array.isArray(rows)) continue;
    const restored: HistoryRow[] = [];
    // Read from the newest end. Array order, not the clock, gives completion order.
    for (let i = rows.length - 1; i >= 0 && restored.length < limit; i--) {
      const { result, at } = record(rows[i]) ?? {};
      if ((result === 'ok' || result === 'drift' || result === 'error') &&
          typeof at === 'number' && Number.isSafeInteger(at) && at >= 0) restored.push({ result, at });
    }
    if (restored.length) history.set(id, restored.reverse());
  }
  return history;
}
