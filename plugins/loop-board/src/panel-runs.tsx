import { Badge, Button, Card, Heading, List, ListItem, Row, Stack, Text } from 'orca';
import type { AgentKey, AgentRow, PullRow, RunStatusRow, State } from './protocol.ts';

type Run = NonNullable<RunStatusRow['run']>;

type RunningLoopCardProps = {
  agent: AgentRow;
  run: Run;
  repo: string | null;
  pulls: readonly PullRow[];
  pricedCostUsd: number | null;
  now: number;
  onFocus?: (key: AgentKey) => unknown;
  onPull?: (pull: PullRow) => unknown;
};

type ClosedLoopCardProps = {
  runId: string;
  repo: string | null;
  closeout: Run['closeout'];
  onDismiss?: () => unknown;
};

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 20 });

const pullClasses: Record<PullRow['cls'], string> = {
  failing: 'Failing',
  pending: 'Pending',
  'awaiting-review': 'Awaiting review',
  ready: 'Ready',
};

function age(at: number | null, now: number): string {
  if (at === null) return 'unknown';
  const seconds = Math.floor(Math.max(0, now - at) / 1000);
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return minutes > 0 ? `${minutes}m` : `${seconds}s`;
}

function stateTone(state: State): 'warning' | 'neutral' {
  return state === 'blocked' || state === 'waiting' || state === 'unknown' ? 'warning' : 'neutral';
}

export function RunningLoopCard({ agent, run, repo, pulls, pricedCostUsd, now, onFocus, onPull }: RunningLoopCardProps) {
  const waiting = agent.loopRoot?.waiting;
  return <Card>
    <Stack gap="sm">
      <Row gap="xs" justify="between" align="center" wrap>
        <Heading level={3}>{`${repo ?? 'Unknown repository'} · ${run.id}`}</Heading>
        {onFocus && <Button size="sm" onPress={() => onFocus(agent.key)}>Focus root</Button>}
      </Row>
      <Row gap="sm" wrap>
        <Text muted>Root</Text>
        <Badge tone={stateTone(agent.state)}>{agent.state}</Badge>
        <Text muted>{`State age: ${age(agent.stateStartedAt, now)}`}</Text>
      </Row>
      <Row gap="sm" wrap>
        <Text muted>{`Elapsed: ${age(run.startedAt, now)}`}</Text>
        <Text muted>{`Priced root cost: ${pricedCostUsd === null ? 'unknown' : usd.format(pricedCostUsd)}`}</Text>
      </Row>
      {waiting && <Text>{`WAITING: ${waiting.what} until ${new Date(waiting.deadline).toISOString()}`}</Text>}
      <Stack gap="xs">
        <Text weight="semibold">Live lanes</Text>
        {agent.subagents.length === 0 ? <Text muted>No live lanes</Text> : agent.subagents.map(lane =>
          <Row key={lane.key} gap="xs" wrap>
            <Text>{lane.description ?? lane.id}</Text>
            <Text muted>{lane.agentType ?? 'Unknown agent type'}</Text>
            <Badge tone={stateTone(lane.state)}>
              {lane.state}
            </Badge>
            <Text muted>{`Age: ${age(lane.startedAt, now)}`}</Text>
          </Row>)}
      </Stack>
      <Stack gap="xs">
        <Text weight="semibold">Pull requests</Text>
        {pulls.length === 0 ? <Text muted>No open pull requests</Text> : <List label="Pull requests">
          {pulls.map(pull => <ListItem key={`${pull.repo}#${pull.number}`} title={pull.title}
            description={`${pull.repo} #${pull.number}`} {...(onPull ? { onPress: () => onPull(pull) } : {})}>
            <Row gap="xs" wrap>
              <Badge>{pullClasses[pull.cls]}</Badge>
              {pull.isDraft && <Badge>Draft</Badge>}
            </Row>
          </ListItem>)}
        </List>}
      </Stack>
    </Stack>
  </Card>;
}

function CloseoutList({ label, items }: { label: string; items: readonly string[] }) {
  return <Stack gap="xs">
    <Text weight="semibold">{label}</Text>
    {items.length === 0 ? <Text muted>None</Text> : <List label={label}>
      {items.map((item, index) => <ListItem key={index} title={item} />)}
    </List>}
  </Stack>;
}

export function ClosedLoopCard({ runId, repo, closeout, onDismiss }: ClosedLoopCardProps) {
  const decisions = closeout?.decisions.length ?? 0;
  return <Card>
    <Stack gap="sm">
      <Row gap="xs" justify="between" align="center" wrap>
        <Heading level={3}>{`${repo ?? 'Unknown repository'} · ${runId}`}</Heading>
        {onDismiss && <Button size="sm" onPress={onDismiss}>Dismiss</Button>}
      </Row>
      <Row gap="xs" wrap>
        <Badge>Closed</Badge>
        {decisions > 0 && <Badge tone="warning">{`${decisions} ${decisions === 1 ? 'decision' : 'decisions'} needed`}</Badge>}
      </Row>
      {closeout ? <>
        <CloseoutList label="Landed" items={closeout.landed} />
        <CloseoutList label="Parked" items={closeout.parked} />
        <CloseoutList label="Decisions needed" items={closeout.decisions} />
      </> : <Text muted>No closeout summary available</Text>}
    </Stack>
  </Card>;
}
