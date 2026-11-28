import { checkoutKey } from './run-attention.ts';
import { pricedCostFor } from './sources/costs.ts';
import type { CostRow } from './sources/costs.ts';
import type { AgentRow, BoardModel, CheckoutKey, LoopRow, PullRow, RunStatusRow, RunStatusSource } from './protocol.ts';

type Run = NonNullable<RunStatusRow['run']>;
export type RunningCard = { key: string; agent: AgentRow; run: Run; repo: string | null; pulls: PullRow[]; pricedCostUsd: number | null };
export type CloseoutCard = { key: string; runId: string; repo: string | null; closeout: Run['closeout'] };

const hour = 3_600_000;
const keyFor = (checkout: CheckoutKey, runId: string) => JSON.stringify([checkout, runId]);
const sameRepo = (a: string | null, b: string | null) => a !== null && b !== null && a.toLowerCase() === b.toLowerCase();

export function runningLoopCards(model: Pick<BoardModel, 'agents' | 'runStatus' | 'pulls'>, costs: readonly CostRow[]): RunningCard[] {
  const cards = new Map<string, RunningCard>();
  for (const { rows } of Object.values(model.agents)) for (const agent of rows) {
    if (!agent.loopRoot) continue;
    const checkout = checkoutKey(agent);
    const status = model.runStatus?.[checkout]?.rows[0];
    const run = status?.run;
    if (!run || run.closed || run.id !== agent.loopRoot.runId) continue;
    const key = keyFor(checkout, run.id);
    if (cards.has(key)) continue;
    const repo = status.repo ?? agent.repo;
    cards.set(key, { key, agent, run, repo,
      pulls: (model.pulls?.rows ?? []).filter(pull => sameRepo(pull.repo, repo)),
      pricedCostUsd: pricedCostFor(costs, agent.workspacePath),
    });
  }
  return [...cards.values()];
}

function estimatedEnd(run: Run, repo: string | null, loops: readonly LoopRow[]): number | null {
  const started = run.startedAt;
  if (started === null) return null;
  // v1 has no close time. Use a nearby catalogue launch when it reports a finish;
  // otherwise the start gives a conservative recency bound for a first sighting.
  const nearest = loops.filter(loop => loop.status === 'finished' && sameRepo(loop.repo, repo))
    .map(loop => ({ loop, gap: Math.abs(loop.launchedAt - started) }))
    .filter(({ gap }) => gap <= 5 * 60_000).sort((a, b) => a.gap - b.gap)[0]?.loop;
  return nearest ? nearest.launchedAt + nearest.wallSeconds * 1000 : started;
}

export function createCloseoutCards() {
  const open = new Set<string>();
  const dismissed = new Set<string>();
  const visible = new Map<string, CloseoutCard>();
  return {
    observe(sources: Record<CheckoutKey, RunStatusSource>, loops: readonly LoopRow[], now: number) {
      for (const [checkout, source] of Object.entries(sources)) {
        if (source.status !== 'ok') continue;
        const status = source.rows[0];
        const run = status?.run;
        if (!run) continue;
        const key = keyFor(checkout, run.id);
        if (dismissed.has(key)) continue;
        if (!run.closed) { open.add(key); continue; }
        if (!open.delete(key) && !visible.has(key)) {
          const end = estimatedEnd(run, status.repo, loops);
          if (end === null || now < end || now - end > 12 * hour) continue;
        }
        visible.set(key, { key, runId: run.id, repo: status.repo, closeout: run.closeout });
      }
    },
    rows: () => [...visible.values()],
    dismiss(key: string) {
      if (visible.delete(key)) dismissed.add(key);
    },
  };
}
