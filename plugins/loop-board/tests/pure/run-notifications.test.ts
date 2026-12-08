import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRunNotifications } from '../../src/run-notifications.ts';
import type { RunStatusRow } from '../../src/protocol.ts';

const id = 'run-20300101-1';
const nextId = 'run-20300101-2';
const both = { notifyLoopDone: true, notifyNeedsYou: true };
const needs = { title: 'Loop needs you', body: 'Open Loop board for details.' };
const row: RunStatusRow = { version: 1, checkout: '/example/demo', repo: 'example/demo', run: null };
const open = (overrides: Partial<NonNullable<RunStatusRow['run']>> = {}): RunStatusRow => ({ ...row, run: {
  id, dir: '/example/demo/codex/run-20300101-1', protocol: 'v5', startedAt: null,
  unattended: false, closed: false, needsYou: [], needsYouAt: null, parked: [], closeout: null, lastMergedAt: null,
  ...overrides,
} });
const request = (what: string, lane = 'build', pr = 2) => ({ what, lane, pr });

test('seeds each checkout, including a null first run, and dedupes text for each run independently', () => {
  const observe = createRunNotifications();
  const initial = open({ needsYou: [request('Review the map')] });
  assert.deepEqual(observe('one', row, true, both), []);
  assert.deepEqual(observe('one', initial, true, both), [needs]);
  assert.deepEqual(observe('two', initial, true, both), []);
  const update = open({ needsYou: [request('Review the chart'), request('Review the chart', 'test', 3)],
    parked: [{ title: 'Review the chart' }, { title: 'Choose a colour' }], unattended: true });
  assert.deepEqual(observe('one', update, true, both), [needs, needs, needs]);
  assert.deepEqual(observe('two', update, true, both), [needs, needs, needs]);
  assert.deepEqual(observe('one', initial, true, both), []);
  assert.deepEqual(observe('one', update, true, both), []);
  assert.ok(update.run);
  assert.deepEqual(observe('one', open({ id: nextId, needsYou: update.run.needsYou }), true, both), [needs]);
});

test('requires previously observed open for a close and reports counts only, once per checkout and run', () => {
  const observe = createRunNotifications();
  const closed = open({ closed: true, closeout: {
    landed: ['Example change', 'Another change'], parked: ['An example item'], decisions: ['An example choice'],
  } });
  assert.deepEqual(observe('one', closed, true, both), []);
  assert.deepEqual(observe('one', open(), true, both), []);
  assert.deepEqual(observe('one', closed, true, both), []);
  assert.deepEqual(observe('two', row, true, both), []);
  assert.deepEqual(observe('two', closed, true, both), []);
  assert.deepEqual(observe('three', open(), true, both), []);
  assert.deepEqual(observe('three', row, true, both), []);
  assert.deepEqual(observe('three', { ...closed, repo: null }, true, both), [
    { title: 'Loop finished: repository', body: '2 landed, 1 parked, 1 decisions' },
  ]);
  assert.deepEqual(observe('three', open(), true, both), []);
  assert.deepEqual(observe('three', closed, true, both), []);
});

test('remembers observations when options are off or needs are not shown for that root', () => {
  const observe = createRunNotifications();
  const initial = open();
  const invisible = open({ needsYou: [request('Review a draft')] });
  const disabled = open({ needsYou: [request('Pick a sample')] });
  const closed = open({ closed: true });
  assert.deepEqual(observe('one', initial, true, both), []);
  assert.deepEqual(observe('one', invisible, false, both), []);
  assert.deepEqual(observe('one', invisible, true, both), []);
  assert.deepEqual(observe('one', disabled, true, { ...both, notifyNeedsYou: false }), []);
  assert.deepEqual(observe('one', disabled, true, both), []);
  assert.deepEqual(observe('one', closed, true, { ...both, notifyLoopDone: false }), []);
  assert.deepEqual(observe('one', closed, true, both), []);
});

test('preserves dedupe at capacity rather than evicting and alerting again', () => {
  const observe = createRunNotifications(4);
  assert.deepEqual(observe('one', open(), true, both), []);
  const update = open({ needsYou: [request('First'), request('Second'), request('Third')] });
  assert.deepEqual(observe('one', update, true, both), [needs, needs]);
  assert.deepEqual(observe('one', update, true, both), []);
  assert.deepEqual(observe('one', open({ closed: true }), true, both), [
    { title: 'Loop finished: example/demo', body: '0 landed, 0 parked, 0 decisions' },
  ]);
});
