import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test as nodeTest } from 'node:test'
import { assert, hostError, mockHost, mount, mountWorker, test } from 'orca/testing'
import * as panelModule from '../../src/panel.tsx'
import scenarios, { samples } from '../../src/panel.check.ts'
import * as workerModule from '../../src/worker.ts'

const runAll = { type: 'Button', text: 'Run all now' }
const runOne = { type: 'Button', text: 'Run now' }
const output = { type: 'Collapsible', label: 'Output' }
const retry = { type: 'Button', text: 'Retry' }

nodeTest('recovers from invalid config when the panel retries', { timeout: 3000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'drift-config-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'drift.json')
  writeFileSync(path, '{', { mode: 0o600 })
  const worker = await mountWorker(workerModule, {
    host: mockHost({ capabilities: ['settings:own', 'storage:own'], settings: { configPath: path } }),
    commands: ['drift.show', 'drift.runAll'],
  })
  t.after(() => worker.deactivate())
  const panel = await mount(panelModule, { host: mockHost({ requests: {
    'drift.state': () => worker.request('drift.state', {}),
    'drift.reload': () => worker.request('drift.reload', {}),
  } }) })
  try {
    const configError = { type: 'Callout', label: 'Configuration error' }
    assert.ok(panel.find(configError))
    assert.ok(panel.find(retry), 'Configuration error should offer Retry')
    assert.ok(panel.find({ type: 'Text', text: /Configuration file in the plugin settings/ }))
    assert.ok(String(await worker.command('drift.show')).includes('Configuration file in the plugin settings'))
    writeFileSync(path, JSON.stringify({ orcaCli: 'orca', checks: [] }))
    await panel.press(retry)
    assert.equal(panel.find(configError), null)
    assert.ok(panel.find({ type: 'EmptyState', label: 'No checks configured' }))
    assert.equal(panel.find({ type: 'Badge', text: 'no checks' })?.props.tone, 'neutral')
    const state = await worker.request('drift.state', {})
    assert.equal(state.configError, null)
    assert.deepEqual(worker.host.callsOf('statusBar.update').at(-1), { id: 'drift', ...state.status })
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.errors, [])
  } finally {
    await panel.unmount()
  }
})

test('retries a failed initial drift state request', async () => {
  let requests = 0
  const panel = await mount(panelModule, { host: mockHost({ requests: {
    'drift.state': () => {
      if (++requests === 1) throw hostError('action_failed')
      return samples['all-ok']
    },
  } }) })
  try {
    const warning = { type: 'Text', text: 'Could not load drift checks.' }
    assert.ok(panel.find(warning))
    assert.ok(panel.find(retry), 'Initial load error should offer Retry')
    await panel.press(retry)
    assert.equal(requests, 2)
    assert.equal(panel.find(warning), null)
    assert.ok(panel.find({ type: 'Badge', text: 'drift ok' }))
  } finally {
    await panel.unmount()
  }
})

test('acknowledges the displayed failure and keeps the real result visible', async () => {
  const { drift: resting, acknowledged } = samples
  const check = resting.checks[0]
  assert.ok(check)
  const { fingerprint } = check
  const calls: unknown[] = []
  const panel = await mount(panelModule, { host: mockHost({ requests: {
    'drift.state': resting,
    'drift.acknowledge': (input: { acknowledged: boolean }) => {
      calls.push(input)
      return input.acknowledged ? acknowledged : resting
    },
  } }) })
  const ack = { type: 'Button', text: 'Acknowledge' }
  const unack = { type: 'Button', text: 'Unacknowledge' }
  try {
    await panel.press(ack)
    assert.equal(panel.find({ type: 'Badge', text: 'drift ok' })?.props.tone, 'success')
    assert.equal(panel.find({ type: 'Badge', text: 'Drift' })?.props.tone, 'warning')
    assert.equal(panel.find({ type: 'Badge', text: 'Acknowledged' })?.props.tone, 'neutral')
    await panel.press(unack)
    assert.deepEqual(calls, [
      { id: 'colour-samples', fingerprint, acknowledged: true },
      { id: 'colour-samples', fingerprint, acknowledged: false },
    ])
    assert.equal(panel.find(unack), null)
    assert.ok(panel.find(ack))
    await panel.post('drift.changed', samples['all-ok'])
    assert.equal(panel.find(ack), null)
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])
  } finally {
    await panel.unmount()
  }
})

for (const name of Object.keys(scenarios) as (keyof typeof scenarios)[]) {
  test(`renders the ${name} sample`, async () => {
    const model = samples[name]
    const panel = await mount(panelModule, { host: mockHost(scenarios[name]) })
    try {
      assert.deepEqual(panel.errors, [])
      assert.deepEqual(panel.warnings, [])
      assert.deepEqual(panel.refusals, [])
      assert.equal(panel.find({ type: 'Badge', text: model.status.text })?.props.tone, model.status.tone)
      assert.equal(panel.findAll(runOne).length, model.checks.length)
      assert.equal(panel.findAll({ type: 'Button', text: 'Acknowledge' }).length, name === 'drift' || name === 'error' ? 1 : 0)
      assert.equal(panel.findAll({ type: 'Button', text: 'Unacknowledge' }).length, name === 'acknowledged' ? 1 : 0)
      assert.equal(panel.findAll({ type: 'RelativeTime' }).length, model.checks.filter(check => check.lastRunAt !== null).length)
      for (const check of model.checks) {
        assert.equal(panel.find({ type: 'Heading', text: check.label })?.props.level, 2)
      }
      if (name === 'error') {
        assert.ok(panel.find({ type: 'Text', text: 'Timed out' }))
        assert.ok(panel.find({ type: 'Text', text: 'Output truncated' }))
      }
      if (name === 'config-error') {
        assert.equal(panel.find({ type: 'Callout', label: 'Configuration error' })?.props.tone, 'danger')
        assert.ok(panel.find({ type: 'Text', text: samples['config-error'].configError }))
        assert.equal(panel.find(runAll), null)
      } else {
        assert.equal(panel.find(runAll)?.props.disabled, false)
      }
    } finally {
      await panel.unmount()
    }
  })
}

test('shows drift metadata and lets a settled output control open and close the tail', async () => {
  const panel = await mount(panelModule, { host: mockHost(scenarios.drift) })
  try {
    const check = samples.drift.checks[0]
    assert.ok(check)
    assert.ok(panel.find({ type: 'Badge', text: 'Drift' }))
    assert.equal(panel.find({ type: 'RelativeTime' })?.props.at, check.lastRunAt)
    assert.ok(panel.find({ type: 'Text', text: 'Duration: 24 ms' }))
    assert.ok(panel.find({ type: 'Text', text: 'Exit code: 1' }))
    assert.equal(panel.valueOf(output), false)
    await panel.toggle(output)
    assert.equal(panel.valueOf(output), true)
    assert.ok(panel.find({ type: 'Code', text: check.outputTail }))
    await panel.toggle(output)
    assert.equal(panel.valueOf(output), false)
  } finally {
    await panel.unmount()
  }
})

test('sends per-check and all-check requests, then settles from worker events', async () => {
  const resting = samples.drift
  const allOk = samples['all-ok']
  const events: unknown[] = []
  const host = mockHost({
    requests: {
      'drift.state': resting,
      'drift.run': (input: unknown) => {
        events.push(input)
        const next = input && typeof input === 'object' && 'id' in input ? resting : allOk
        return { ...next, checks: next.checks.map(check => ({ ...check, running: true })) }
      },
    },
  })
  const panel = await mount(panelModule, { host })
  try {
    await panel.press(runOne)
    assert.deepEqual(events, [{ id: 'colour-samples' }])
    assert.equal(panel.find(runOne)?.props.disabled, true)
    assert.equal(panel.find(runAll)?.props.disabled, true)
    assert.ok(panel.find({ type: 'Badge', text: 'Running' }))

    await panel.post('drift.changed', allOk)
    assert.ok(panel.find({ type: 'Badge', text: 'drift ok' }))
    assert.equal(panel.find(runAll)?.props.disabled, false)
    await panel.press(runAll)
    assert.deepEqual(events, [{ id: 'colour-samples' }, {}])
    assert.equal(panel.find(runAll)?.props.disabled, true)
    assert.deepEqual(panel.findAll(runOne).map(button => button.props.disabled), [true, true])
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])
  } finally {
    await panel.unmount()
  }
})
