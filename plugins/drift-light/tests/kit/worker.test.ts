import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { mockHost, mountWorker } from 'orca/testing';
import type { DriftModel } from '../../src/protocol.ts';
import * as worker from '../../src/worker.ts';

async function fixture(t: TestContext) {
  const dir = mkdtempSync('/tmp/drift-worker-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function script(name: string, body: string) {
    const path = join(dir, name);
    writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o700 });
    return path;
  }
  const path = join(dir, 'drift.json');
  const drift = script('drift', 'printf "out of date\\n"; exit 1');
  const owns = script('ok', 'printf "current\\n"');
  const checks = [
    { id: 'files', label: 'Files', argv: [owns], everyMinutes: 5 },
    { id: 'pins', label: 'Pins', argv: [drift] },
    { id: 'health', label: 'Health', argv: [script('error', 'printf "unavailable\\n" >&2; exit 2')] },
  ];
  const cli = script('orca', `
case "$1 $2 $3" in
  'plugin list --json') printf '%s' '{"result":{"plugins":[
    {"pluginKey":"local.drift-light","status":"running","isDev":true},
    {"pluginKey":"sample.drift-light","status":"running","isDev":false},
    {"pluginKey":"other.drift-light","status":"stopped","isDev":false}
  ]}}' ;;
  'plugin open sample.drift-light') [ "$4 $5" = '--panel drift' ] ;;
  *) exit 2 ;;
esac`);
  let stamp = 1;
  function configure(next = checks, concurrency = 2) {
    writeFileSync(path, JSON.stringify({ orcaCli: cli, concurrency, checks: next }), { mode: 0o600 });
    utimesSync(path, stamp, stamp++);
  }
  configure();
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: new Date(2020, 0, 1, 8) });
  const host = mockHost({ capabilities: ['settings:own'], settings: { configPath: path } });
  const mounted = await mountWorker(worker, { host, commands: ['drift.show', 'drift.runAll'] });
  t.after(() => mounted.deactivate());
  async function state() { return await mounted.request('drift.state', {}) as DriftModel; }
  async function tick(ms: number) { t.mock.timers.tick(ms); await setImmediate(); }
  async function settled() {
    while (true) {
      const latest = await state();
      if (latest.checks.every(check => !check.running)) return latest;
      await setImmediate();
    }
  }
  return { configure, checks, drift, path, host, mounted, state, tick, settled };
}

test('starts at 30 seconds, runs in order, and reports all three results', { timeout: 3000 }, async t => {
  const f = await fixture(t);
  assert.deepEqual((await f.state()).checks.map(row => row.result), ['never-run', 'never-run', 'never-run']);
  await f.tick(29_999);
  assert.equal(f.mounted.logs.length, 0);
  const waiting = await f.state();
  assert.equal(waiting.status.text, 'drift …');
  assert.ok(waiting.checks.every(check => !check.running));
  await f.tick(1);
  const model = await f.settled();
  assert.deepEqual(model.checks.map(row => row.result), ['ok', 'drift', 'error']);
  assert.equal(model.status.text, 'drift 1 ?1');
  assert.match(model.status.tooltip, /Pins: out of date/);
  assert.match(model.status.tooltip, /Health: unavailable/);
  assert.ok(f.mounted.logs.some(line => /^check files: ok exit=0 \d+ms$/.test(line)));
  assert.ok(f.mounted.posts.some(post => post.event === 'drift.changed' &&
    (post.payload as DriftModel).status.text === 'drift 1 ?1'));
  assert.deepEqual(f.host.callsOf('statusBar.update').at(-1), { id: 'drift', ...model.status });
  assert.deepEqual(f.mounted.refusals, []);
  assert.equal(await f.mounted.command('drift.show'), 'show: opened sample.drift-light');
});

test('long check output still updates the status item without losing the labels or time', { timeout: 3000 }, async t => {
  const f = await fixture(t);
  writeFileSync(f.checks[2].argv[0], `#!/bin/sh\nprintf '%s\\n' '${'x'.repeat(350)}' >&2\nexit 2\n`);
  await f.tick(30_000);
  const model = await f.settled();
  assert.match(model.checks[2].outputTail, /x{350}/);
  const status = f.host.callsOf('statusBar.update').at(-1) as DriftModel['status'];
  assert.equal(status.text, 'drift 1 ?1');
  assert.ok(status.tooltip.length <= 256);
  assert.match(status.tooltip, /Pins:.*\nHealth:.*\nupdated 08:00$/);
  assert.deepEqual(f.mounted.refusals, []);
});

test('manual requests deduplicate running and queued work and return before completion', { timeout: 3000 }, async t => {
  const f = await fixture(t);
  const initial = await f.mounted.request('drift.run', { id: 'pins' }) as DriftModel;
  assert.equal(initial.checks[1].running, true);
  assert.equal(initial.checks[1].lastRunAt, null);
  await f.mounted.request('drift.run', { id: 'pins' });
  assert.equal(await f.mounted.command('drift.runAll'), 'started 2 checks');
  assert.equal(await f.mounted.command('drift.runAll'), 'started 0 checks');
  assert.deepEqual((await f.settled()).checks.map(row => row.result), ['ok', 'drift', 'error']);
  assert.equal(f.mounted.logs.filter(line => line.startsWith('check ')).length, 3);
});

test('reload replaces only changed checks and keeps the original interval for unchanged ones', { timeout: 3000 }, async t => {
  const f = await fixture(t);
  await f.tick(30_000);
  const initial = await f.settled();
  f.configure([f.checks[0], { ...f.checks[1], label: 'Updated pins' }, f.checks[2]]);
  await f.tick(30_000);
  const reloaded = await f.settled();
  assert.deepEqual(reloaded.checks[0], initial.checks[0]);
  assert.deepEqual(reloaded.checks[2], initial.checks[2]);
  assert.equal(reloaded.checks[1].label, 'Updated pins');
  assert.equal(reloaded.checks[1].lastRunAt, initial.now + 30_000);
  assert.ok(f.mounted.posts.some(post => (post.payload as DriftModel).checks.some(row =>
    row.label === 'Updated pins' && row.result === 'never-run')));
  await f.tick(270_000);
  const next = await f.settled();
  assert.equal(next.checks[0].lastRunAt, initial.now + 300_000);
  assert.equal(next.checks[2].lastRunAt, initial.checks[2].lastRunAt);
});

test('reload discards in-flight results and cancels stale queued runs', { timeout: 3000 }, async t => {
  const f = await fixture(t);
  f.configure(f.checks, 1);
  await f.tick(60_000);
  await f.settled();
  const logStart = f.mounted.logs.length;
  const posting = f.mounted.posts.length;
  await f.mounted.request('drift.run', {});
  f.configure([{ ...f.checks[0], label: 'New files', argv: [f.drift] }], 2);
  await f.tick(60_000);
  const current = await f.state();
  assert.deepEqual(current.checks.map(row => row.label), ['New files']);
  assert.equal((await f.settled()).checks[0].result, 'drift');
  assert.deepEqual(f.mounted.posts.slice(posting + 1).map(post =>
    (post.payload as DriftModel).checks.map(row => row.label)),
  [['New files'], ['New files']]);
  assert.deepEqual(f.mounted.logs.slice(logStart).map(line => line.split(' exit=')[0]),
    ['check files: ok', 'check files: drift']);
});

test('missing config clears checks and stops timers until an owned file reappears', { timeout: 3000 }, async t => {
  const f = await fixture(t);
  await f.tick(30_000);
  await f.settled();
  unlinkSync(f.path);
  await f.tick(30_000);
  const invalid = await f.state();
  assert.equal(invalid.status.text, 'config error');
  assert.equal(invalid.status.tone, 'danger');
  assert.ok(invalid.configError?.includes(f.path));
  assert.deepEqual(invalid.checks, []);
  assert.match(String(await f.mounted.command('drift.show')), /no valid configuration/);
  const logCount = f.mounted.logs.length;
  await f.tick(300_000);
  assert.equal(f.mounted.logs.length, logCount);
  f.configure([f.checks[0]]);
  await f.tick(60_000);
  assert.equal((await f.settled()).status.text, 'drift ok');
});
