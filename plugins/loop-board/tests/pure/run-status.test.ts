import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { buildRunStatusArgv, parseRunStatus } from '../../src/sources/run-status.ts';
import { parseWaiting } from '../../src/time.ts';

const checkout = '/example/atlas';
const good = { version: 1, checkout, repo: 'example/atlas', run: {
  id: 'run-20300101-1', dir: `${checkout}/codex/run-20300101-1`, protocol: 'v5',
  startedAt: '2030-01-01T12:00:00.123456+00:00', unattended: true, closed: false,
  needsYou: [{ lane: null, pr: null, what: 'Choose the title' }, { lane: '-', pr: 0, what: 'Check status' }],
  needsYouAt: '2030-01-01T06:15:00-06:00', parked: [{ title: 'Review the map' }], closeout: null, lastMergedAt: null,
} };

test('parses the v1 record, null run and closeout, ignoring additive fields', () => {
  assert.deepEqual(parseRunStatus({ ...good, future: true }), { ...good, run: {
    ...good.run, startedAt: Date.UTC(2030, 0, 1, 12, 0, 0, 123), needsYouAt: Date.UTC(2030, 0, 1, 12, 15),
  } });
  assert.deepEqual(parseRunStatus({ ...good, repo: null, run: null }), { ...good, repo: null, run: null });
  const closeout = { landed: ['Change'], parked: [], decisions: ['Use labels'] };
  const closed = parseRunStatus({ ...good, run: { ...good.run, closed: true, closeout } });
  assert.ok(!('error' in closed));
  assert.deepEqual(closed.run?.closeout, closeout);
});

test('refuses missing fields, bad nested values and wrong versions', () => {
  for (const [raw, path] of [
    [{ ...good, version: 2 }, '$.version:'], [{ ...good, checkout: 'relative' }, '$.checkout:'],
    [{ version: 1, checkout, repo: null }, '$.run:'],
    [{ ...good, run: { ...good.run, needsYouAt: undefined } }, '$.run.needsYouAt:'],
    [{ ...good, run: { ...good.run, startedAt: '2030-02-30T12:00:00Z' } }, '$.run.startedAt:'],
    [{ ...good, run: { ...good.run, needsYou: [{ lane: null, pr: null }] } }, '$.run.needsYou[0].what:'],
    [{ ...good, run: { ...good.run, parked: [{ title: 123 }] } }, '$.run.parked[0].title:'],
    [{ ...good, run: { ...good.run, closeout: { landed: [], parked: [] } } }, '$.run.closeout.decisions:'],
  ] as const) {
    const actual = parseRunStatus(raw);
    assert.ok('error' in actual && actual.error.startsWith(path), JSON.stringify(actual));
  }
});

test('WAITING must be the final nonblank line, with strict ISO date/time and UTC for no offset', () => {
  const noon = Date.UTC(2030, 0, 1, 12);
  for (const [text, deadline] of [
    ['2030-01-01T12:00', noon], ['2030-01-01T12:00Z', noon], ['2030-01-01T12:00:00Z', noon],
    ['2030-01-01T14:30+02:30', noon], ['2030-01-01T07:00:00.123456-0500', noon + 123],
    ['2030-01-01T14:00+02', noon], ['2032-02-29T12:00Z', Date.UTC(2032, 1, 29, 12)],
  ] as const) {
    assert.deepEqual(parseWaiting(`We can wait.\r\nWAITING: review until ${text}\r\n \n`), { what: 'review', deadline });
  }
  for (const text of [null, 'not waiting', 'WAITING: review until tomorrow', 'WAITING: review until 2030-02-29T12:00Z',
    'WAITING: review until 2030-01-01T24:00Z', 'WAITING: review until 2030-01-01T12:00+02:99',
    'WAITING: review until 2030-01-01', 'Not a directive: WAITING: review until 2030-01-01T12:00Z',
    'WAITING: review until 2030-01-01T12:00Z\nActually, proceed.',
    'WAITING: review until 2030-01-01T12:00Z\nWAITING: invalid until tomorrow',
  ]) assert.equal(parseWaiting(text), null, text ?? 'null');
  assert.deepEqual(parseWaiting('WAITING: earlier until 2030-01-01T11:00Z\nWAITING: pause until review until 2030-01-01T12:00Z'),
    { what: 'pause until review', deadline: noon });
});

test('passes local paths literally and SSH paths as exactly one POSIX shell word', () => {
  const local = ['example-tool', '--json'];
  const ssh = ['/example/bin/ssh', 'example.invalid', 'run-status', '--json'];
  const path = "/example/a b'; printf INJECTED; $(printf EXPANDED) `printf TICK` $HOME & | < > # \\ * ?";
  assert.deepEqual(buildRunStatusArgv(local, path), [...local, path]);
  assert.deepEqual(buildRunStatusArgv(ssh, checkout), [...ssh, checkout]);
  for (const hostile of ['/example/path; printf INJECTED; #', path]) {
    const argv = buildRunStatusArgv(ssh, hostile);
    assert.ok(Array.isArray(argv));
    // Simulate OpenSSH's remote argv join. The only program run is a local POSIX shell.
    const joined = ['set --', ...argv.slice(4)].join(' ');
    const result = spawnSync('/bin/sh', ['-c', `${joined}\nprintf '%s\\n' "$#" "$1"`], { encoding: 'utf8', timeout: 1000 });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `1\n${hostile}\n`);
  }
  assert.deepEqual(buildRunStatusArgv(local, '/example/new\nline'), [...local, '/example/new\nline']);
  assert.match((buildRunStatusArgv(ssh, '/example/new\nline') as { error: string }).error, /control/);
  assert.match((buildRunStatusArgv(local, 'relative') as { error: string }).error, /absolute/);
});
