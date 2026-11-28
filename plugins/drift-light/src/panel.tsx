import {
  Badge, Button, Callout, Card, Code, Collapsible, EmptyState, Heading, RelativeTime,
  Row, Spinner, Stack, Text, atom, plugin, read, set,
} from 'orca'
import type { PanelContext } from 'orca'
import type { DriftModel } from './protocol.ts'

type Check = DriftModel['checks'][number]

const model = atom<DriftModel | null>(null)
const message = atom<string | null>(null)
const pending = atom(false)
const run = atom<((id?: string) => Promise<void>) | null>(null)

const results = {
  'never-run': { text: 'Never run', tone: 'neutral' },
  ok: { text: 'OK', tone: 'success' },
  drift: { text: 'Drift', tone: 'warning' },
  error: { text: 'Error', tone: 'warning' },
} as const

export function setup({ signal, subscriptions }: PanelContext) {
  let posts = 0
  subscriptions.push(plugin.on('drift.changed', (next) => {
    posts++
    if (!read(model)) set(message, null)
    set(model, next)
  }))

  function accept(next: DriftModel, before: number) {
    const current = read(model)
    // A completion or reload can reach the panel before an older reply.
    if (!signal.aborted && (before === posts || !current || next.now > current.now)) {
      set(model, next)
    }
  }

  const before = posts
  void plugin.request('drift.state', {}, { signal }).then(
    (next) => accept(next, before),
    () => { if (!signal.aborted && !read(model)) set(message, 'Could not load drift checks.') },
  )

  set(run, async (id) => {
    if (signal.aborted || read(pending)) return
    const before = posts
    set(pending, true)
    set(message, null)
    try {
      accept(await plugin.request('drift.run', id === undefined ? {} : { id }, { signal }), before)
    } catch {
      if (!signal.aborted) set(message, 'Could not start the requested checks.')
    } finally {
      if (!signal.aborted) set(pending, false)
    }
  })
}

function checkRow(check: Check, now: number, busy: boolean, onRun: (id: string) => unknown) {
  const result = results[check.result]
  return (
    <Card key={check.id}>
      <Stack gap="sm">
        <Row gap="sm" align="center" wrap>
          <Text weight="semibold">{check.label}</Text>
          <Badge tone={result.tone}>{result.text}</Badge>
          {check.running && <Badge tone="accent">Running</Badge>}
          <Button size="sm" variant="outline" disabled={busy || check.running} onPress={() => onRun(check.id)}>
            Run now
          </Button>
        </Row>
        <Row gap="sm" wrap>
          <Text size="xs" muted>
            Last run: {check.lastRunAt === null ? 'Never' : <RelativeTime at={Math.min(check.lastRunAt, now)} />}
          </Text>
          <Text size="xs" muted>Duration: {check.durationMs === null ? 'Unavailable' : `${check.durationMs} ms`}</Text>
          <Text size="xs" muted>Exit code: {check.exitCode ?? 'Unavailable'}</Text>
        </Row>
        {check.outputTail && (
          <Collapsible title="Output" defaultOpen={false}>
            <Code block>{check.outputTail}</Code>
          </Collapsible>
        )}
      </Stack>
    </Card>
  )
}

export default function Panel() {
  const state = read(model)
  const error = read(message)
  const busy = read(pending)
  const start = read(run)
  return (
    <Stack gap="md">
      <Row align="center" gap="sm" wrap>
        <Heading level={1}>Drift light</Heading>
        {state && <Badge tone={state.status.tone}>{state.status.text}</Badge>}
        {state && state.checks.length > 0 && state.configError === null && start && (
          <Button disabled={busy || state.checks.every(check => check.running)} onPress={() => start()}>
            Run all now
          </Button>
        )}
      </Row>
      {error && <Callout tone="warning"><Text>{error}</Text></Callout>}
      {!state && !error && <Spinner label="Loading drift checks" />}
      {state && (state.configError !== null ? (
        <Callout tone="danger" title="Configuration error"><Text>{state.configError}</Text></Callout>
      ) : state.checks.length === 0 ? (
        <EmptyState title="No checks configured" />
      ) : start && state.checks.map(check => checkRow(check, state.now, busy, start)))}
    </Stack>
  )
}
