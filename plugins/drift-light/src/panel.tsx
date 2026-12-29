import {
  Badge, Button, Callout, Card, Code, Collapsible, EmptyState, Heading, RelativeTime,
  Row, Spinner, Stack, Text, atom, plugin, read, set,
} from 'orca'
import type { PanelContext } from 'orca'
import { groupChecks } from './groups.ts'
import { defaultConfigPath, failureCauseLabels } from './protocol.ts'
import type { DriftModel, HistoryRow } from './protocol.ts'

type Check = DriftModel['checks'][number]

const model = atom<DriftModel | null>(null)
const message = atom<string | null>(null)
const pending = atom(false)
type Actions = {
  load: () => Promise<void>
  reload: () => Promise<void>
  run: (id?: string) => Promise<void>
  acknowledge: (check: Check) => Promise<void>
}
const actions = atom<Actions | null>(null)

const results = {
  'never-run': { text: 'Never run', tone: 'neutral' },
  ok: { text: 'OK', tone: 'success' },
  drift: { text: 'Drift', tone: 'warning' },
  error: { text: 'Error', tone: 'warning' },
} as const

const dots = {
  ok: { glyph: '●', tone: 'success' },
  drift: { glyph: '◉', tone: 'warning' },
  error: { glyph: '○', tone: 'danger' },
} as const satisfies Record<HistoryRow['result'], { glyph: string; tone: string }>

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

  async function request(send: () => Promise<DriftModel>, failure: string, loadingState = false) {
    if (signal.aborted || read(pending)) return
    const before = posts
    set(pending, true)
    set(message, null)
    try {
      accept(await send(), before)
    } catch {
      if (!signal.aborted && (!loadingState || !read(model))) set(message, failure)
    } finally {
      if (!signal.aborted) set(pending, false)
    }
  }

  const load = () => request(() => plugin.request('drift.state', {}, { signal }), 'Could not load drift checks.', true)
  set(actions, {
    load,
    reload: () => request(() => plugin.request('drift.reload', {}, { signal }), 'Could not reload the configuration.'),
    run: id => request(() => plugin.request('drift.run', id === undefined ? {} : { id }, { signal }),
      'Could not start the requested checks.'),
    acknowledge: async ({ id, fingerprint, acknowledged }) => {
      if (fingerprint) await request(() => plugin.request('drift.acknowledge',
        { id, fingerprint, acknowledged: !acknowledged }, { signal }), 'Could not change the acknowledgement.')
    },
  })
  void load()
}

function checkRow(check: Check, now: number, busy: boolean, actions: Actions, headingLevel: 2 | 3) {
  const result = results[check.result]
  return (
    <Card key={check.id}>
      <Stack gap="sm">
        <Row gap="sm" align="center" wrap>
          <Heading level={headingLevel}>{check.label}</Heading>
          <Badge tone={result.tone}>{result.text}</Badge>
          {check.acknowledged && <Badge tone="neutral">Acknowledged</Badge>}
          {check.running && <Badge tone="accent">Running</Badge>}
          <Button size="sm" variant="outline" disabled={busy || check.running} onPress={() => actions.run(check.id)}>
            Run now
          </Button>
          {check.fingerprint && (check.result === 'drift' || check.result === 'error') && (
            <Button size="sm" variant="outline" disabled={busy} onPress={() => actions.acknowledge(check)}>
              {check.acknowledged ? 'Unacknowledge' : 'Acknowledge'}
            </Button>
          )}
        </Row>
        <Row gap="sm" wrap>
          <Text size="xs" muted>
            Last run: {check.lastRunAt === null ? 'Never' : <RelativeTime at={Math.min(check.lastRunAt, now)} />}
          </Text>
          <Text size="xs" muted>Duration: {check.durationMs === null ? 'Unavailable' : `${check.durationMs} ms`}</Text>
          <Text size="xs" muted>Exit code: {check.exitCode ?? 'Unavailable'}</Text>
          {check.cause && <Text size="xs" muted>{failureCauseLabels[check.cause]}</Text>}
          {check.truncated && <Text size="xs" muted>Output truncated</Text>}
        </Row>
        {check.history && check.history.length > 0 && (
          <Stack gap="xs">
            <Row gap="xs" wrap>
              <Text size="xs" muted>History:</Text>
              {check.history.map(({ result }, i) => (
                <Text key={i} size="xs" tone={dots[result].tone}>{dots[result].glyph}</Text>
              ))}
            </Row>
            <Text size="xs" muted>Oldest first: {check.history.map(({ result }) => results[result].text).join(', ')}</Text>
          </Stack>
        )}
        {check.fix !== undefined && (check.result === 'drift' || check.result === 'error') && (
          <Stack gap="xs">
            <Text size="xs" muted>To fix, run:</Text>
            <Code block>{check.fix}</Code>
          </Stack>
        )}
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
  const controls = read(actions)
  const groups = groupChecks(state?.checks ?? [])
  return (
    <Stack gap="md">
      <Row align="center" gap="sm" wrap>
        <Heading level={1}>Drift light</Heading>
        {state && <Badge tone={state.status.tone}>{state.status.text}</Badge>}
        {state && state.checks.length > 0 && state.configError === null && controls && (
          <Button disabled={busy || state.checks.every(check => check.running)} onPress={() => controls.run()}>
            Run all now
          </Button>
        )}
      </Row>
      {error && (
        <Callout tone="warning">
          <Stack gap="sm">
            <Text>{error}</Text>
            {!state && controls && <Button disabled={busy} onPress={controls.load}>Retry</Button>}
          </Stack>
        </Callout>
      )}
      {!state && !error && <Spinner label="Loading drift checks" />}
      {state && (state.configError !== null ? (
        <Callout tone="danger" title="Configuration error">
          <Stack gap="sm">
            <Text>{state.configError}</Text>
            <Text>Create or fix the JSON file at the path above. The default is {defaultConfigPath}; you can change it under Configuration file in the plugin settings.</Text>
            {controls && <Button disabled={busy} onPress={controls.reload}>Retry</Button>}
          </Stack>
        </Callout>
      ) : state.checks.length === 0 ? (
        <EmptyState title="No checks configured" />
      ) : controls && (
        <Stack gap="md">
          {state.checks.some(check => check.history?.length) && (
            <Text size="xs" muted>History, oldest first: ● OK · ◉ Drift · ○ Error</Text>
          )}
          {[...groups].map(([group, checks]) => {
            const section = group ?? (groups.size > 1 ? 'Ungrouped' : undefined)
            return (
              <Stack key={group === undefined ? 'ungrouped' : `group:${group}`} gap="md">
                {section !== undefined && <Heading level={2}>{section}</Heading>}
                {checks.map(check => checkRow(check, state.now, busy, controls, section === undefined ? 2 : 3))}
              </Stack>
            )
          })}
        </Stack>
      ))}
    </Stack>
  )
}
