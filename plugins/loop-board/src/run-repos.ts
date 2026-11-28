import type { BoardModel } from './protocol.ts';
import { agentsPoll, checkoutKey, freshAt, runStatusPoll } from './run-attention.ts';

export const cataloguePoll = { everyMs: 120_000, timeoutMs: 30_000 };

export function runningRunInfo(model: Pick<BoardModel, 'agents' | 'runStatus' | 'loops'>, now: number) {
  const repos = new Map<string, string>();
  let running = model.loops !== null && freshAt(model.loops, now, cataloguePoll) !== null
    && model.loops.rows.some(row => row.status === 'running');
  for (const source of Object.values(model.agents)) {
    if (freshAt(source, now, agentsPoll) === null) continue;
    for (const agent of source.rows) {
      if (!agent.loopRoot) continue;
      const status = model.runStatus?.[checkoutKey(agent)];
      if (!status || freshAt(status, now, runStatusPoll) === null) continue;
      const row = status.rows[0];
      if (!row?.run || row.run.closed || row.run.id !== agent.loopRoot.runId) continue;
      running = true;
      const slug = row.repo?.toLowerCase();
      if (slug && row.repo && !repos.has(slug)) repos.set(slug, row.repo);
    }
  }
  return { running, repos: [...repos.values()].sort() };
}
