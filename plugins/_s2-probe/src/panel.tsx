import {
  atom,
  Badge,
  Button,
  Heading,
  plugin,
  read,
  Row,
  set,
  Stack,
  update,
  type PanelContext
} from 'orca'

const total = atom<number | null>(null)
const step = atom('step', 1, { persist: 'plugin' })

async function add(): Promise<void> {
  const answer = await plugin.request('counter.add', { by: read(step) })
  set(total, answer.total)
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('counter.changed', (payload) => set(total, payload.total)))
  void plugin.request('counter.get').then((answer) => set(total, answer.total))
}

export default function Panel() {
  const value = read(total)
  const by = read(step)
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Counter</Heading>
        <Badge tone="accent">{value === null ? '-' : value}</Badge>
      </Row>
      <Row gap="xs">
        <Button onPress={add}>Add {by}</Button>
        <Button variant="ghost" onPress={() => update(step, (n) => (n === 1 ? 10 : 1))}>
          Step {by === 1 ? 10 : 1}
        </Button>
      </Row>
    </Stack>
  )
}
