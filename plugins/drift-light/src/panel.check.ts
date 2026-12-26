import { defineCheck } from 'orca/testing'
import type { DriftModel } from './protocol.ts'

const now = Date.now()
const neverRun: DriftModel['checks'][number] = {
  id: 'colour-samples',
  label: 'Colour samples',
  result: 'never-run',
  running: false,
  lastRunAt: null,
  durationMs: null,
  exitCode: null,
  cause: null,
  truncated: false,
  outputTail: '',
}
const ok = {
  ...neverRun,
  result: 'ok',
  lastRunAt: now - 60_000,
  durationMs: 24,
  exitCode: 0,
  outputTail: 'All samples match.',
} satisfies DriftModel['checks'][number]

const drift = {
  ...ok, result: 'drift', exitCode: 1, outputTail: 'Sample blue differs.\nExpected: sky blue.', fingerprint: 'a'.repeat(64),
} satisfies DriftModel['checks'][number]

export const samples = {
  'never-run': {
    checks: [neverRun],
    status: { text: 'drift …', tone: 'neutral', tooltip: 'Colour samples: never run' },
    configError: null,
    now,
  },
  'all-ok': {
    checks: [ok, { ...ok, id: 'paper-samples', label: 'Paper samples' }],
    status: { text: 'drift ok', tone: 'success', tooltip: 'Updated 12:00' },
    configError: null,
    now,
  },
  drift: {
    checks: [drift],
    status: { text: 'drift 1', tone: 'warning', tooltip: 'Colour samples: Sample blue differs.' },
    configError: null,
    now,
  },
  acknowledged: {
    checks: [{ ...drift, acknowledged: true }],
    status: { text: 'drift ok', tone: 'success', tooltip: 'Updated 12:00' },
    configError: null,
    now,
  },
  error: {
    checks: [{ ...ok, result: 'error', exitCode: null, cause: 'timeout', truncated: true,
      outputTail: 'Reading samples…', fingerprint: 'b'.repeat(64) }],
    status: { text: 'drift ?1', tone: 'warning', tooltip: 'Colour samples: Timed out · Output truncated · Reading samples…' },
    configError: null,
    now,
  },
  'config-error': {
    checks: [],
    status: { text: 'config error', tone: 'danger', tooltip: 'Configuration could not be read' },
    configError: 'example.json: checks must be an array',
    now,
  },
} satisfies Record<string, DriftModel>

function scenario(model: DriftModel) {
  return { requests: { 'drift.state': model } }
}

export default defineCheck({
  'never-run': scenario(samples['never-run']),
  'all-ok': scenario(samples['all-ok']),
  drift: scenario(samples.drift),
  acknowledged: scenario(samples.acknowledged),
  error: scenario(samples.error),
  'config-error': scenario(samples['config-error']),
})
