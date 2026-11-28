import type { AgentKey, AgentRow, BoardModel, State } from './protocol.ts';
import { mainRedReasons } from './sources/default-branches.ts';
import { isFreshRateLimit, rateLimitTone } from './sources/rate-limits.ts';

function blocked(state: State): boolean {
  return state === 'blocked' || state === 'waiting';
}

// Call on a successful poll, against only this environment's prior tracked rows.
// Replacing that snapshot with this result drops keys absent from the new poll.
export function trackNeedsInput(previous: readonly AgentRow[], current: readonly AgentRow[], now: number): AgentRow[] {
  const since = new Map<AgentKey, number>();
  for (const agent of previous) {
    if (agent.needsInput && agent.needsInputSince !== null) since.set(agent.key, agent.needsInputSince);
  }
  return current.map(agent => {
    const needsInput = blocked(agent.state) || agent.subagents.some(lane => blocked(lane.state));
    return { ...agent, needsInput, needsInputSince: needsInput ? (since.get(agent.key) ?? now) : null };
  });
}

function updated(now: number): string {
  const date = new Date(now);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `updated ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function dwellText(ageMs: number): string {
  return ageMs < 60_000 ? `${Math.floor(ageMs / 1000)}s` : `${Math.floor(ageMs / 60_000)}m`;
}

function prCount(n: number): string {
  return `${n} ${n === 1 ? 'PR' : 'PRs'}`;
}

export function deriveStatus(
  model: Omit<BoardModel, 'status'>,
  config: { blockedAfterSeconds: number } | null,
  now: number,
): BoardModel['status'] {
  const footer = updated(now);
  if (model.configError !== null) {
    return { text: 'config error', tone: 'danger', tooltip: `${model.configError}\n${footer}` };
  }

  let working = 0;
  const blocks: { ageMs: number; label: string }[] = [];
  const sourceWarnings: string[] = [];
  for (const [environment, source] of Object.entries(model.agents)) {
    let unknown = false;
    // Last-good rows remain visible, but loss of contact is not evidence of a longer block.
    const observedAt = source.status === 'failing' ? source.lastOkAt : now;
    for (const agent of source.rows) {
      if (agent.state === 'working') working++;
      if (agent.state === 'unknown') unknown = true;
      const ageMs = observedAt === null || agent.needsInputSince === null ? 0 : Math.max(0, observedAt - agent.needsInputSince);
      if (blocked(agent.state)) blocks.push({ ageMs, label: agent.workspace });
      for (const lane of agent.subagents) {
        if (lane.state === 'unknown') unknown = true;
        if (blocked(lane.state)) blocks.push({ ageMs, label: `${agent.workspace}: ${lane.description ?? lane.id}` });
      }
    }
    if (source.status === 'failing') sourceWarnings.push(`agents (${environment}) source failing`);
    else if (unknown) sourceWarnings.push(`agents (${environment}): ${source.error ?? 'unknown state'}`);
  }

  let failing = 0;
  let overdue = 0;
  for (const pull of model.pulls?.rows ?? []) {
    if (pull.isDraft) continue;
    if (pull.cls === 'failing') failing++;
    else if (pull.cls === 'awaiting-review' && pull.overdue) overdue++;
  }
  if (model.loops?.status === 'failing') sourceWarnings.push('loops source failing');
  if (model.pulls?.status === 'failing') sourceWarnings.push('pulls source failing');
  if (model.costs?.status === 'failing') sourceWarnings.push('session costs source failing');
  if (model.rateLimits?.status === 'failing') sourceWarnings.push('rate limits source failing');
  if (model.defaultBranches?.status === 'failing') sourceWarnings.push('default branches source failing');
  for (const source of Object.values(model.runStatus ?? {})) {
    if (source.status === 'failing') sourceWarnings.push(`run-status (${source.environment} · ${source.workspace}) source failing`);
  }

  const branchReasons = mainRedReasons(model.defaultBranches?.rows ?? []);
  const danger: string[] = [...branchReasons];
  const warning: string[] = [];
  const reasonLine = (workspace: string, reason: string) => `${workspace}: ${reason}`.replace(/[\r\n]+/g, ' ');
  const stalls = model.stalls ?? [];
  for (const row of stalls) (row.tone === 'danger' ? danger : warning).push(reasonLine(row.workspace, row.reason));
  let highUsage = 0;
  const limits = model.rateLimits;
  if (limits) for (const row of limits.rows) {
    if (!isFreshRateLimit(row.sampledAt, now)) continue;
    const tone = rateLimitTone(row, limits.warnPercent, limits.loopRunning);
    if (tone === 'neutral') continue;
    highUsage++;
    const label = [row.agent, row.limitId, row.windowKind].filter(Boolean).join(' · ');
    (tone === 'danger' ? danger : warning).push(reasonLine('rate limit', `${label} ${row.usedPercent}%`));
  }
  const thresholdMs = config === null ? Infinity : config.blockedAfterSeconds * 1000;
  for (const { ageMs, label } of blocks.sort((a, b) => b.ageMs - a.ageMs)) {
    const reasons = ageMs >= thresholdMs ? danger : warning;
    reasons.push(`${label} blocked for ${dwellText(ageMs)}`);
  }
  if (failing) danger.push(`${prCount(failing)} failing`);
  if (overdue) warning.push(`${prCount(overdue)} awaiting review`);
  warning.push(...sourceWarnings);
  for (const row of model.needsYou ?? []) {
    const reason = row.kind === 'parked' ? `Parked: ${row.reason}` : row.reason;
    (row.tone === 'danger' ? danger : warning).push(reasonLine(row.workspace, reason));
  }

  const closeouts = (model.closeoutCards ?? []).filter(card => card.closeout?.decisions.length);
  for (const card of closeouts) warning.push(reasonLine(card.repo ?? card.runId, 'closeout decisions needed'));

  const parts = [];
  if (working) parts.push(`${working} working`);
  if (blocks.length) parts.push(`${blocks.length} blocked`);
  if (failing + overdue) parts.push(prCount(failing + overdue));
  if (model.needsYou?.length) parts.push(`${model.needsYou.length} need you`);
  if (stalls.length) parts.push(`${stalls.length} ${stalls.length === 1 ? 'stall' : 'stalls'}`);
  if (closeouts.length) parts.push(`${closeouts.length} ${closeouts.length === 1 ? 'closeout' : 'closeouts'}`);
  if (branchReasons.length) parts.push(`${branchReasons.length} ${branchReasons.length === 1 ? 'red branch' : 'red branches'}`);
  if (highUsage) parts.push('rate limit');
  return {
    text: parts.join(' · ') || 'idle',
    tone: danger.length ? 'danger' : warning.length ? 'warning' : 'neutral',
    tooltip: [...[...danger, ...warning].slice(0, 3), footer].join('\n'),
  };
}
