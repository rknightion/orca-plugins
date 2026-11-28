import { assert, mockHost, mount, test } from 'orca/testing'
import * as panelModule from '../../src/panel.tsx'
import scenarios, { samples } from '../../src/panel.check.ts'

const runAll = { type: 'Button', text: 'Run all now' }
const runOne = { type: 'Button', text: 'Run now' }
const output = { type: 'Collapsible', label: 'Output' }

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
      assert.equal(panel.findAll({ type: 'RelativeTime' }).length, model.checks.filter(check => check.lastRunAt !== null).length)
      for (const check of model.checks) {
        assert.ok(panel.find({ type: 'Text', text: check.label }))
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
