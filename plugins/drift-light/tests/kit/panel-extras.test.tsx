import { assert, mockHost, mount, test } from 'orca/testing'
import * as panelModule from '../../src/panel.tsx'
import { samples } from '../../src/panel.check.ts'
import type { CheckState, DriftModel } from '../../src/protocol.ts'

const acknowledged = samples.acknowledged.checks[0]
assert.ok(acknowledged)
const fix = (id: string) => `printf '<${id}> %s' "$HOME";\ntrue`
const row = (id: string, result: CheckState['result'], group?: string): CheckState => ({
  ...acknowledged, id, label: `Check ${id}`, result, fix: fix(id), acknowledged: id === 'beta',
  ...(group === undefined ? {} : { group }),
  ...(id === 'beta' ? { history: [{ result: 'ok', at: 5 }, { result: 'drift', at: 6 }, { result: 'error', at: 7 }] } : {}),
})

test('groups rows and shows literal fix text for errors and acknowledged drift only', async () => {
  const start: DriftModel = { ...samples.acknowledged, checks: [
    row('loose', 'never-run'), row('beta', 'drift', 'Zebra'), row('alpha', 'error', 'Ant'), row('gamma', 'ok', 'Zebra'),
  ] }
  const panel = await mount(panelModule, { host: mockHost({ requests: { 'drift.state': start } }) })
  try {
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.findAll({ type: 'Heading' }).map(node => node.text), ['Drift light', 'Zebra', 'Ant'])
    assert.deepEqual(panel.findAll({ type: 'Text' }).map(node => node.text).filter(text => text.startsWith('Check ')),
      ['Check beta', 'Check gamma', 'Check alpha', 'Check loose'])
    assert.equal(panel.findAll({ type: 'Text', text: 'To fix, run:' }).length, 2)
    for (const id of ['beta', 'alpha']) {
      assert.equal(panel.find({ type: 'Code', text: fix(id) })?.props.block, true)
      assert.equal(panel.find({ type: 'Link', text: fix(id) }), null)
      assert.equal(panel.find({ type: 'Button', text: fix(id) }), null)
    }
    for (const id of ['gamma', 'loose']) assert.equal(panel.find({ type: 'Code', text: fix(id) }), null)
    assert.deepEqual(panel.findAll({ type: 'Text' }).map(node => node.text).filter(text => /^[●◉○]$/.test(text)),
      ['●', '◉', '○'])

    await panel.post('drift.changed', { ...start, checks: start.checks.map(check => ({ ...check, result: 'ok' })) })
    assert.equal(panel.find({ type: 'Text', text: 'To fix, run:' }), null)
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.warnings, [])
    assert.deepEqual(panel.refusals, [])
  } finally {
    await panel.unmount()
  }
})

test('describes history in completion order on its own check card', async () => {
  const start: DriftModel = { ...samples.acknowledged, checks: [
    row('beta', 'drift'), { ...row('alpha', 'error'), history: [] }, row('gamma', 'ok'),
  ] }
  const panel = await mount(panelModule, { host: mockHost({ requests: { 'drift.state': start } }) })
  try {
    assert.ok(panel.find({ type: 'Card', text: /Check beta.*Oldest first: OK, Drift, Error/ }),
      'Check beta should describe its saved outcomes in completion order')
    assert.equal(panel.findAll({ type: 'Text', text: /^Oldest first:/ }).length, 1)
  } finally {
    await panel.unmount()
  }
})
