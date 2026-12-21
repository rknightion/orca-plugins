import { createHash } from 'node:crypto';
import { runAttentionDefaults } from './config.ts';
import type { RunAttentionConfig } from './config.ts';
import type { AgentRow, BoardModel, CheckoutKey, NeedsYouRow, RunStatusRow, SourceState, StallRow } from './protocol.ts';

const minute = 60_000;
const hour = 60 * minute;
export const agentsPoll = { everyMs: 20_000, timeoutMs: 15_000 };
export const runStatusPoll = { everyMs: minute, timeoutMs: 20_000 };
const ageLimit = ({ everyMs, timeoutMs }: typeof agentsPoll) => everyMs + timeoutMs;

type Need = Pick<NeedsYouRow, 'key' | 'kind' | 'lane' | 'pr' | 'reason'>;

function dedupeKey(parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export function checkoutKey(agent: AgentRow): CheckoutKey {
  return agent.workspacePath === undefined
    ? JSON.stringify([agent.environment, null, agent.workspaceId ?? agent.key])
    : JSON.stringify([agent.environment, agent.workspacePath]);
}

export function trackRootSilence(previous: AgentRow[], rows: AgentRow[], previousAt: number | null, now: number): AgentRow[] {
  const contiguous = previousAt !== null && now >= previousAt && now - previousAt <= ageLimit(agentsPoll);
  const prior = new Map(contiguous ? previous.map(agent => [agent.key, agent]) : []);
  return rows.map(agent => {
    if (!agent.loopRoot || agent.state !== 'working' || agent.stateStartedAt === null) return agent;
    const before = prior.get(agent.key);
    const unchanged = before?.loopRoot && before.state === 'working'
      && before.loopRoot.runId === agent.loopRoot.runId && before.workspacePath === agent.workspacePath
      && before.stateStartedAt === agent.stateStartedAt && before.loopRoot.messageSignature === agent.loopRoot.messageSignature;
    const unchangedSince = (unchanged ? before.loopRoot?.unchangedSince : null) ?? now;
    return { ...agent, loopRoot: { ...agent.loopRoot, unchangedSince } };
  });
}

export function* runNeedItems(run: RunStatusRow['run']): Iterable<Omit<Need, 'key'>> {
  if (!run || run.closed) return;
  for (const { what, lane, pr } of run.needsYou) yield { kind: 'request', reason: what, lane, pr };
  for (const { title } of run.parked) yield { kind: 'parked', reason: title, lane: null, pr: null };
  if (run.unattended && run.needsYou.length) {
    yield { kind: 'unattended', reason: 'Unattended run has open requests', lane: null, pr: null };
  }
}

function runNeeds(key: CheckoutKey, run: RunStatusRow['run']): Need[] {
  if (!run) return [];
  const counts = new Map<string, number>();
  return Array.from(runNeedItems(run), item => {
    const { kind, lane, pr, reason } = item;
    const signature = dedupeKey([key, run.id, kind, lane, pr, reason]);
    const occurrence = counts.get(signature) ?? 0;
    counts.set(signature, occurrence + 1);
    return { ...item, key: `${signature}:${occurrence}` };
  });
}

export function trackRunNeeds(previous: ReadonlyMap<string, number>, key: CheckoutKey, row: RunStatusRow,
  now: number): Map<string, number> {
  return new Map(runNeeds(key, row.run).map(item => [item.key, previous.get(item.key) ?? now]));
}

export function freshAt(source: SourceState<unknown>, now: number, poll: typeof agentsPoll): number | null {
  const at = source.lastOkAt;
  return source.status === 'ok' && at !== null && now >= at && now - at <= ageLimit(poll) ? at : null;
}

export function deriveRunAttention(model: Pick<BoardModel, 'agents' | 'runStatus'>,
  needsSince: ReadonlyMap<CheckoutKey, ReadonlyMap<string, number>>, config: RunAttentionConfig, now: number) {
  const { needsYouRedMinutes, wakeGraceMinutes, noMergeWarnHours, silentMinutes } = { ...runAttentionDefaults, ...config };
  const needsYou: NeedsYouRow[] = [];
  const stalls: StallRow[] = [];
  const seenNeeds = new Set<CheckoutKey>();
  const seenMerges = new Set<CheckoutKey>();
  for (const source of Object.values(model.agents)) {
    const agentsAt = freshAt(source, now, agentsPoll);
    for (const agent of source.rows) {
      const root = agent.loopRoot;
      if (!root) continue;
      const key = checkoutKey(agent);
      const status = model.runStatus?.[key];
      const row = status?.rows[0];
      // Never attribute another run in the same checkout to this root.
      const run = row?.run?.id === root.runId ? row.run : null;
      if (run?.closed) continue;
      const base = { checkoutKey: key, runId: root.runId, environment: agent.environment, workspace: agent.workspace };
      if (run && status?.lastOkAt != null && !seenNeeds.has(key)) {
        seenNeeds.add(key);
        for (const item of runNeeds(key, run)) {
          const firstSeenAt = needsSince.get(key)?.get(item.key) ?? status.lastOkAt;
          needsYou.push({ ...base, ...item, firstSeenAt,
            tone: status.lastOkAt - firstSeenAt > needsYouRedMinutes * minute ? 'danger' : 'warning' });
        }
      }
      if (agentsAt === null) continue;
      const waiting = root.waiting;
      if (waiting && agent.stateStartedAt !== null && agent.stateStartedAt < waiting.deadline
        && agentsAt - waiting.deadline > wakeGraceMinutes * minute) {
        stalls.push({ ...base, key: dedupeKey([key, root.runId, 'missed-wake', agent.key, waiting.deadline]),
          agentKey: agent.key, kind: 'missed-wake', tone: 'danger', reason: `Missed wake: ${waiting.what}` });
      }
      const statusAt = status ? freshAt(status, now, runStatusPoll) : null;
      if (!run || statusAt === null) continue;
      // A null merge time is unknown, not a stall. An earlier run's merge does not count against this one.
      const mergeAt = run.lastMergedAt === null ? null : Math.max(run.lastMergedAt, run.startedAt ?? 0);
      if (mergeAt !== null && !seenMerges.has(key)) {
        seenMerges.add(key);
        const elapsed = statusAt - mergeAt;
        if (elapsed >= 3 * hour || elapsed > noMergeWarnHours * hour) {
          stalls.push({ ...base, key: dedupeKey([key, root.runId, 'no-merge']), agentKey: null,
            kind: 'no-merge', tone: elapsed >= 3 * hour ? 'danger' : 'warning',
            reason: `No merge for ${Math.floor(elapsed / minute)}m` });
        }
      }
      if (agent.state === 'working' && root.unchangedSince !== null && agentsAt - root.unchangedSince >= silentMinutes * minute) {
        stalls.push({ ...base, key: dedupeKey([key, root.runId, 'silent-root', agent.key]), agentKey: agent.key,
          kind: 'silent-root', tone: 'warning', reason: `Silent root for ${Math.floor((agentsAt - root.unchangedSince) / minute)}m` });
      }
    }
  }
  return { needsYou, stalls };
}
