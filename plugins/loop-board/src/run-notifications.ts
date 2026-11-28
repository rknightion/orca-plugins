import { createHash } from 'node:crypto';
import type { NotificationConfig } from './config.ts';
import type { CheckoutKey, RunStatusRow } from './protocol.ts';
import { runNeedItems } from './run-attention.ts';

type Notification = { title: string; body: string };
const needsYou: Notification = { title: 'Loop needs you', body: 'Open Loop board for details.' };
const finishedPrefix = 'Loop finished: ';

function finished({ repo, run }: RunStatusRow): Notification {
  const closeout = run?.closeout;
  // Orca allows 120 UTF-16 code units. Fall back rather than exposing malformed metadata.
  const name = repo && finishedPrefix.length + repo.length <= 120 && /^[\w.-]+\/[\w.-]+$/.test(repo)
    ? repo : 'repository';
  return {
    title: `${finishedPrefix}${name}`,
    body: `${closeout?.landed.length ?? 0} landed, ${closeout?.parked.length ?? 0} parked, ${closeout?.decisions.length ?? 0} decisions`,
  };
}

function key(...parts: string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export function createRunNotifications(capacity = 16_384) {
  // Keep history through source removal, reloads and failures. Do not evict at capacity:
  // suppress unknown identities instead of risking duplicate notifications later.
  const history = new Map<string, 'seen' | 'open' | 'closed'>();
  function remember(id: string, state: 'seen' | 'open' | 'closed'): boolean {
    if (history.size >= capacity || history.has(id)) return false;
    history.set(id, state);
    return true;
  }

  return (checkout: CheckoutKey, row: RunStatusRow, matchesRoot: boolean, config: NotificationConfig): Notification[] => {
    const scope = key(checkout);
    const seeded = history.has(scope);
    if (!seeded && !remember(scope, 'seen')) return [];
    const { run } = row;
    if (!run) return [];
    const runKey = key(scope, run.id);
    if (run.closed) {
      const wasOpen = history.get(runKey) === 'open';
      if (wasOpen) history.set(runKey, 'closed');
      else remember(runKey, 'closed');
      return wasOpen && config.notifyLoopDone ? [finished(row)] : [];
    }
    remember(runKey, 'open');
    const alerts: Notification[] = [];
    for (const { reason } of runNeedItems(run)) {
      if (history.size >= capacity) break;
      if (remember(key(runKey, reason), 'seen') && seeded && matchesRoot && config.notifyNeedsYou) {
        alerts.push(needsYou);
      }
    }
    return alerts;
  };
}
