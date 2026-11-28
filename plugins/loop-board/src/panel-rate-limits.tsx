import { Badge, EmptyState, Heading, Progress, Row, Stack, Text } from 'orca';
import { isFreshRateLimit, rateLimitTone } from './sources/rate-limits.ts';
import type { RateLimitRow } from './sources/rate-limits.ts';

function resetLabel(resetsAt: number | null, now: number): string {
  if (resetsAt === null) return 'Reset time unavailable';
  if (resetsAt <= now) return 'Reset time passed';
  const minutes = Math.ceil((resetsAt - now) / 60_000);
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  const duration = hours === 0 ? `${minutes}m` : remainder === 0 ? `${hours}h` : `${hours}h ${remainder}m`;
  return `Resets in ${duration}`;
}

export function RateLimits({ rows, now, warnPercent, loopRunning }: {
  rows: readonly RateLimitRow[]; now: number; warnPercent: number; loopRunning: boolean;
}) {
  const fresh = rows.filter(row => isFreshRateLimit(row.sampledAt, now));
  return <Stack gap="sm">
    <Heading level={2}>Rate limits</Heading>
    {fresh.length === 0 && <EmptyState title="No recent rate-limit samples" />}
    {fresh.map(row => {
      const label = [row.agent, row.limitId, row.windowKind].filter(Boolean).join(' · ');
      const usage = row.usedPercent;
      return <Stack key={JSON.stringify([row.agent, row.limitId, row.windowKind])} gap="xs">
        <Row gap="xs" wrap>
          <Text weight="semibold">{label}</Text>
          {usage === null
            ? <Text muted>Usage unavailable</Text>
            : <Badge tone={rateLimitTone(row, warnPercent, loopRunning)}>{`${usage}%`}</Badge>}
          <Text muted>{resetLabel(row.resetsAt, now)}</Text>
        </Row>
        {usage !== null && <Progress label={`${label} usage`} labelHidden value={Math.min(usage, 100)} />}
      </Stack>;
    })}
  </Stack>;
}
