import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { classifyPull, parsePulls } from '../../src/sources/pulls.ts';

const now = Date.parse('2026-01-01T12:00:00Z');
const reviewWaitMinutes = 20;

function fixture() {
  return JSON.parse(readFileSync(new URL('../../fixtures/pulls.good.json', import.meta.url), 'utf8'));
}

function rows(input: unknown = fixture()) {
  const parsed = parsePulls(input);
  assert.ok('rows' in parsed);
  return parsed.rows;
}

function rowAt(index: number, input: unknown = fixture()) {
  const row = rows(input)[index];
  assert.ok(row);
  return row;
}

for (const [number, cls, overdue, greenForMinutes] of [
  [11, 'failing', false, null], // A head review does not override failure.
  [12, 'pending', false, null],
  [13, 'awaiting-review', true, 25], // An old review does not count. Auto-merge is armed.
  [14, 'ready', false, 30], // A submitted comment counts; approval is not needed for this class.
  [15, 'failing', false, null], // Still carries a class; isDraft keeps it separate.
  [16, 'pending', false, null], // No rollup.
] as const) {
  test(`PR ${number} classifies as ${cls}`, () => {
    const row = rows().find(row => row.number === number);
    assert.ok(row);
    assert.deepEqual(classifyPull(row, now, reviewWaitMinutes), { cls, overdue, greenForMinutes });
  });
}

test('uses latest context time, overdue strictly after the boundary, independent of auto-merge', () => {
  const input = fixture();
  input.data.search.nodes[2].autoMergeRequest = null;
  const row = rowAt(2, input);
  const boundary = Date.parse('2026-01-01T11:55:00Z');
  assert.equal(row.autoMerge, false);
  assert.deepEqual(classifyPull(row, boundary, reviewWaitMinutes), {
    cls: 'awaiting-review', overdue: false, greenForMinutes: 20,
  });
  assert.deepEqual(classifyPull(row, boundary + 1, reviewWaitMinutes), {
    cls: 'awaiting-review', overdue: true, greenForMinutes: 20,
  });
  assert.equal(row.greenForMinutes, null, 'classification leaves the worker-held parse row unchanged');
});

test('a green draft is not overdue even with no head review', () => {
  const input = fixture();
  input.data.search.nodes[2].isDraft = true;
  assert.deepEqual(classifyPull(rowAt(2, input), now, reviewWaitMinutes), {
    cls: 'awaiting-review', overdue: false, greenForMinutes: 25,
  });
});

test('EXPECTED takes precedence over a head review', () => {
  const input = fixture();
  input.data.search.nodes[3].commits.nodes[0].commit.statusCheckRollup.state = 'EXPECTED';
  assert.deepEqual(classifyPull(rowAt(3, input), now, reviewWaitMinutes), {
    cls: 'pending', overdue: false, greenForMinutes: null,
  });
});

test('an unsubmitted head review and a review without a commit do not count', () => {
  const input = fixture();
  input.data.search.nodes[3].reviews.nodes = [
    { state: 'PENDING', submittedAt: null, commit: { oid: 'head-14' } },
    { state: 'APPROVED', submittedAt: '2026-01-01T11:51:00Z', commit: null },
  ];
  assert.equal(classifyPull(rowAt(3, input), now, reviewWaitMinutes).cls, 'awaiting-review');
});

test('without dated contexts age is unknown; a future timestamp is clamped to zero', () => {
  const input = fixture();
  const contexts = input.data.search.nodes[2].commits.nodes[0].commit.statusCheckRollup.contexts;
  contexts.nodes = [{ __typename: 'CheckRun', completedAt: null }];
  assert.deepEqual(classifyPull(rowAt(2, input), now, reviewWaitMinutes), {
    cls: 'awaiting-review', overdue: false, greenForMinutes: null,
  });
  contexts.nodes[0].completedAt = '2026-01-01T12:02:00Z';
  assert.deepEqual(classifyPull(rowAt(2, input), now, reviewWaitMinutes), {
    cls: 'awaiting-review', overdue: false, greenForMinutes: 0,
  });
});

test('spreading the derived fields yields a plain model row and does not affect future classification', () => {
  const row = rowAt(2);
  const modelRow = { ...row, ...classifyPull(row, now, reviewWaitMinutes) };
  assert.equal(modelRow.greenForMinutes, 25);
  assert.equal(modelRow.overdue, true);
  assert.equal(classifyPull(row, now + 60_000, reviewWaitMinutes).greenForMinutes, 26);
  assert.deepEqual(Object.keys(modelRow), Object.keys(row));
});
