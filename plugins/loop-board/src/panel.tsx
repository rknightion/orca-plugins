import {
  Badge, Button, Callout, Card, Collapsible, EmptyState, Heading, List, ListItem,
  RelativeTime, Row, Spinner, Stack, Text, atom, plugin, read, set, shell,
} from 'orca';
import type { PanelContext } from 'orca';
import { RateLimits } from './panel-rate-limits.tsx';
import { ClosedLoopCard, RunningLoopCard } from './panel-runs.tsx';
import type { AgentKey, AgentRow, BoardModel, LoopRow, NeedsYouRow, PullRow, SourceState, StallRow } from './protocol.ts';
import type { DefaultBranchRow } from './sources/default-branches.ts';

const model = atom<BoardModel | null>(null);
const notice = atom<string | null>(null);
const focusError = atom<string | null>(null);
const refresh = atom<(() => Promise<void>) | null>(null);
type Action = (key: string) => Promise<void>;
const actions = atom<{ focus: Action; dismiss: Action } | null>(null);

export function setup(ctx: PanelContext) {
  let revision = 0;
  async function request(name: 'board.state' | 'board.refresh') {
    const requested = ++revision;
    try {
      const result = await plugin.request(name, {}, { signal: ctx.signal });
      if (!ctx.signal.aborted && requested === revision) {
        set(model, result);
        set(notice, null);
      }
    } catch {
      if (!ctx.signal.aborted && requested === revision) set(notice, 'Could not reach the Loop board worker.');
    }
  }
  ctx.subscriptions.push(plugin.on('board.changed', next => {
    revision++;
    set(model, next);
    set(notice, null);
  }));
  set(refresh, () => request('board.refresh'));
  let focusRevision = 0;
  set(focusError, null);
  set(actions, {
    async focus(key) {
      const requested = ++focusRevision;
      set(focusError, null);
      try {
        const result = await plugin.request('board.focus', { key }, { signal: ctx.signal });
        if (!ctx.signal.aborted && requested === focusRevision && !result.ok) set(focusError, `could not switch: ${result.error}`);
      } catch {
        if (!ctx.signal.aborted && requested === focusRevision) set(focusError, 'could not switch: worker unavailable');
      }
    },
    async dismiss(key) {
      const requested = ++revision;
      try {
        const result = await plugin.request('board.dismiss', { key }, { signal: ctx.signal });
        if (!ctx.signal.aborted && requested === revision) set(model, result);
      } catch {
        if (!ctx.signal.aborted && requested === revision) set(notice, 'Could not dismiss the closeout.');
      }
    },
  });
  void request('board.state');
}

function SourceFooter({ source, now }: { source: Omit<SourceState<unknown>, 'rows'>; now: number }) {
  return <Stack gap="xs">
    {source.error !== null && <Callout tone="warning" title={source.status === 'failing' ? 'Source failed' : 'Source warning'}>
      <Text>{source.error}</Text>
      {source.failingSince !== null && <Text muted>Since <RelativeTime at={Math.min(now, source.failingSince)} /></Text>}
    </Callout>}
    <Text muted>
      {source.lastOkAt === null ? 'No successful poll yet' : <>Last good <RelativeTime at={Math.min(now, source.lastOkAt)} /></>}
      {source.running ? ' · refreshing' : ''}
    </Text>
  </Stack>;
}

function agentRank(agent: AgentRow): number {
  return agent.needsInput ? 0 : agent.state === 'working' ? 1 : agent.state === 'unknown' ? 2 : 3;
}

function ageCell(at: number | null, now: number) {
  return at === null ? null : <RelativeTime at={Math.min(now, at)} muted />;
}

function Agent({ agent, now }: { agent: AgentRow; now: number }) {
  const focus = agent.address ? read(actions)?.focus : undefined;
  const title = agent.conversationName ?? agent.agentType ?? 'Agent';
  const detail = <Stack gap="xs">
    <Row gap="xs" wrap>
      {!focus && <Text weight="semibold">{title}</Text>}
      <Badge tone={agent.needsInput || agent.state === 'unknown' ? 'warning' : 'neutral'}>{agent.state}</Badge>
      {ageCell(agent.stateStartedAt, now)}
    </Row>
    {agent.mainState !== null && <Text muted>Main agent: {agent.mainState}</Text>}
    {agent.message !== null && <Text muted>{agent.message}</Text>}
    {agent.subagents.map(lane => <Row key={lane.key} gap="xs" wrap>
      <Text>Lane: {lane.description ?? lane.agentType ?? lane.id}</Text>
      <Badge tone={lane.state === 'blocked' || lane.state === 'waiting' || lane.state === 'unknown' ? 'warning' : 'neutral'}>{lane.state}</Badge>
      {ageCell(lane.startedAt, now)}
    </Row>)}
  </Stack>;
  return focus ? <List label="Agent"><ListItem title={title} onPress={() => focus(agent.key)}>{detail}</ListItem></List> : detail;
}

function Workspaces({ rows, now }: { rows: AgentRow[]; now: number }) {
  const groups = new Map<string, AgentRow[]>();
  for (const agent of [...rows].sort((a, b) => agentRank(a) - agentRank(b))) {
    const key = agent.workspaceId ?? agent.workspacePath ?? JSON.stringify([agent.workspace, agent.repo, agent.branch]);
    const group = groups.get(key);
    if (group) group.push(agent);
    else groups.set(key, [agent]);
  }
  return <Stack gap="sm">{Array.from(groups, ([key, agents]) => {
    const first = agents[0];
    if (!first) return null;
    return <Card key={key}>
      <Stack gap="sm">
        <Text weight="semibold">{first.workspace}</Text>
        {(first.repo || first.branch) && <Text muted>{[first.repo, first.branch].filter(Boolean).join(' · ')}</Text>}
        {agents.map(agent => <Agent key={agent.key} agent={agent} now={now} />)}
      </Stack>
    </Card>;
  })}</Stack>;
}

function Agents({ agents, now, cardRoots }: Pick<BoardModel, 'agents' | 'now'> & { cardRoots: ReadonlySet<AgentKey> }) {
  return <Stack gap="sm">
    <Heading level={2}>Agents</Heading>
    {Object.entries(agents).map(([name, source]) => {
      const old = (agent: AgentRow) => agent.state === 'done' && !agent.needsInput && agent.stateStartedAt !== null
        && now - agent.stateStartedAt > 3_600_000;
      const flat = source.rows.filter(agent => !cardRoots.has(agent.key));
      const recent = flat.filter(agent => !old(agent));
      const earlier = flat.filter(old);
      return <Stack key={name} gap="xs">
        <Heading level={3}>{name}</Heading>
        {flat.length === 0 && <EmptyState title={source.rows.length > 0 ? 'No other agents' : 'No agents'} />}
        {recent.length > 0 && <Workspaces rows={recent} now={now} />}
        {earlier.length > 0 && <Collapsible title={`Earlier finished agents (${earlier.length})`}>
          <Workspaces rows={earlier} now={now} />
        </Collapsible>}
        <SourceFooter source={source} now={now} />
      </Stack>;
    })}
  </Stack>;
}

function RunAttention({ needsYou = [], stalls = [], runStatus, now }: Pick<BoardModel, 'needsYou' | 'stalls' | 'runStatus' | 'now'>) {
  const context = (row: NeedsYouRow | StallRow) => {
    const path = runStatus?.[row.checkoutKey]?.path;
    return [row.environment, row.workspace, row.runId, path].filter(Boolean).join(' · ');
  };
  const sources = Object.entries(runStatus ?? {});
  const failing = sources.filter(([, source]) => source.status === 'failing').length;
  return <Stack gap="sm">
    {(runStatus || needsYou.length > 0) && <Stack gap="xs">
      <Heading level={2}>Needs you</Heading>
      {needsYou.length === 0 ? <EmptyState title="No items need you" /> : <List label="Needs you">
        {needsYou.map(item => <ListItem key={item.key} title={item.reason} description={context(item)}>
          <Row gap="xs" wrap>
            <Badge tone={item.tone}>{item.kind === 'request' ? 'Needs you' : item.kind === 'parked' ? 'Parked' : 'Unattended'}</Badge>
            {item.lane && item.lane !== '-' && <Text>{`Lane: ${item.lane}`}</Text>}
            {!!item.pr && <Text>{`PR #${item.pr}`}</Text>}
            {ageCell(item.firstSeenAt, now)}
          </Row>
        </ListItem>)}
      </List>}
    </Stack>}
    {stalls.length > 0 && <Stack gap="xs">
      <Heading level={2}>Stalls</Heading>
      <List label="Stalls">{stalls.map(item => <ListItem key={item.key} title={item.reason} description={context(item)}>
        <Badge tone={item.tone}>Stall</Badge>
      </ListItem>)}</List>
    </Stack>}
    {sources.length > 0 && <Collapsible title={failing ? `Run-status sources (${failing} failing)` : 'Run-status sources'} defaultOpen={failing > 0}>
      <Stack gap="sm">{sources.map(([key, source]) => <Stack key={key} gap="xs">
        <Text>{[source.environment, source.workspace, source.path].filter(Boolean).join(' · ')}</Text>
        <SourceFooter source={source} now={now} />
      </Stack>)}</Stack>
    </Collapsible>}
  </Stack>;
}

function Loops({ source, now }: { source: SourceState<LoopRow>; now: number }) {
  return <Stack gap="sm">
    <Heading level={2}>Loops</Heading>
    {source.rows.length === 0 ? <EmptyState title="No recent loop runs" /> : <List label="Loop runs">
      {source.rows.map(loop => <ListItem key={loop.id} title={`${loop.repo} · Run ${loop.id}`}>
        <Row gap="xs" wrap><Badge>{loop.status}</Badge>{ageCell(loop.launchedAt, now)}</Row>
        <Text muted>{loop.lanes} lanes · {loop.commits} commits · {loop.toolErrors} tool errors · {Math.floor(loop.wallSeconds)}s</Text>
      </ListItem>)}
    </List>}
    <SourceFooter source={source} now={now} />
  </Stack>;
}

const pullGroups: { title: string; matches: (row: PullRow) => boolean }[] = [
  { title: 'Failing', matches: row => !row.isDraft && row.cls === 'failing' },
  { title: 'Awaiting review', matches: row => !row.isDraft && row.cls === 'awaiting-review' },
  { title: 'Pending', matches: row => !row.isDraft && row.cls === 'pending' },
  { title: 'Ready', matches: row => !row.isDraft && row.cls === 'ready' },
  { title: 'Drafts', matches: row => row.isDraft },
];

function isGitHub(url: string): boolean {
  if (!url.startsWith('https://github.com/')) return false;
  try { return new URL(url).origin === 'https://github.com'; }
  catch { return false; }
}

async function openPull(pull: PullRow) {
  if (!isGitHub(pull.url)) return;
  try { await shell.openExternal(pull.url); }
  catch { set(notice, 'Could not open the pull request.'); }
}

function RunCards({ runningCards = [], closeoutCards = [], costs, now }: Pick<BoardModel, 'runningCards' | 'closeoutCards' | 'costs' | 'now'>) {
  const controls = read(actions);
  return <Stack gap="sm">
    {runningCards.length > 0 && <Stack gap="xs">
      <Heading level={2}>Running loops</Heading>
      {runningCards.map(({ key, ...card }) => <RunningLoopCard key={key} {...card} now={now}
        {...(card.agent.address && controls ? { onFocus: controls.focus } : {})} onPull={openPull} />)}
    </Stack>}
    {closeoutCards.length > 0 && <Stack gap="xs">
      <Heading level={2}>Closeouts</Heading>
      {closeoutCards.map(({ key, ...card }) => <ClosedLoopCard key={key} {...card}
        {...(controls ? { onDismiss: () => controls.dismiss(key) } : {})} />)}
    </Stack>}
    {costs?.status === 'failing' && <Stack gap="xs"><Text muted>Session costs</Text><SourceFooter source={costs} now={now} /></Stack>}
  </Stack>;
}

function Pulls({ source, total, now }: { source: SourceState<PullRow>; total: number | null; now: number }) {
  return <Stack gap="sm">
    <Heading level={2}>Pull requests</Heading>
    {source.rows.length === 0 && <EmptyState title="No open pull requests" />}
    {pullGroups.map(group => {
      const rows = source.rows.filter(group.matches).sort((a, b) => Number(b.overdue) - Number(a.overdue));
      return rows.length > 0 && <Stack key={group.title} gap="xs">
        <Heading level={3}>{group.title}</Heading>
        <List label={group.title}>
          {rows.map(pull => <ListItem key={`${pull.repo}#${pull.number}`}
            title={pull.title} description={`${pull.repo} #${pull.number}`}
            {...(isGitHub(pull.url) ? { onPress: () => openPull(pull) } : {})}>
            <Row gap="xs" wrap>
              {pull.greenForMinutes !== null && <Text muted={!pull.overdue}>{`green for ${pull.greenForMinutes}m`}</Text>}
              {pull.autoMerge && <Badge>auto-merge</Badge>}
            </Row>
          </ListItem>)}
        </List>
      </Stack>;
    })}
    {total !== null && total > source.rows.length && <Text muted>{`Showing ${source.rows.length} of ${total} pull requests`}</Text>}
    <SourceFooter source={source} now={now} />
  </Stack>;
}

function DefaultBranches({ source, now }: { source: SourceState<DefaultBranchRow>; now: number }) {
  return <Stack gap="xs">
    <Heading level={2}>Default branches</Heading>
    {source.rows.length === 0 ? <EmptyState title="No branch status yet" /> : <List label="Default branches">
      {source.rows.map(row => <ListItem key={row.repo} title={row.repo} description={row.name}>
        <Badge tone={row.state === 'FAILURE' || row.state === 'ERROR' ? 'danger' : 'neutral'}>{row.state ?? 'No check status'}</Badge>
      </ListItem>)}
    </List>}
    <SourceFooter source={source} now={now} />
  </Stack>;
}

export default function Panel() {
  const current = read(model);
  const error = read(notice);
  const terminalError = read(focusError);
  const onRefresh = read(refresh);
  return <Stack gap="md">
    <Row justify="between" align="center" wrap>
      <Heading level={1}>Loop board</Heading>
      <Button icon="refresh" {...(onRefresh ? { onPress: onRefresh } : {})}>Refresh now</Button>
    </Row>
    {error !== null && <Callout tone="warning" title={error} />}
    {terminalError !== null && <Callout tone="warning" title={terminalError} />}
    {current === null ? (error === null && <Spinner label="Loading Loop board" />)
      : current.configError !== null ? <Callout tone="danger" title="Configuration error"><Text>{current.configError}</Text></Callout>
        : <Stack gap="md">
          {(current.runStatus || current.needsYou?.length || current.stalls?.length) ? <RunAttention {...current} /> : null}
          {(current.runningCards?.length || current.closeoutCards?.length || current.costs?.status === 'failing') ? <RunCards {...current} /> : null}
          <Agents agents={current.agents} now={current.now} cardRoots={new Set(current.runningCards?.map(card => card.agent.key))} />
          {current.loops && <Loops source={current.loops} now={current.now} />}
          {current.pulls && <Pulls source={current.pulls} total={current.pullsTotal} now={current.now} />}
          {current.defaultBranches && <DefaultBranches source={current.defaultBranches} now={current.now} />}
          {current.rateLimits && <Stack gap="xs">
            <RateLimits {...current.rateLimits} now={current.now} />
            <SourceFooter source={current.rateLimits} now={current.now} />
          </Stack>}
        </Stack>}
  </Stack>;
}
