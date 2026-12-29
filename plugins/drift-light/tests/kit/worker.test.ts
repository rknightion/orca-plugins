import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { setImmediate, setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { hostError, mockHost, mountWorker } from 'orca/testing';
import type { MockHostOptions } from 'orca/testing';
import type { OrcaWorkerApi } from 'orca/worker';
import type { DriftModel } from '../../src/protocol.ts';
import * as worker from '../../src/worker.ts';

const ackKey = 'drift.acknowledgements';
const historyKey = 'drift.history';

type TestCheck = { id: string; label: string; argv: string[]; everyMinutes?: number };

function checkAt<T>(items: readonly T[], index: number): T {
  const item = items[index];
  assert.ok(item !== undefined);
  return item;
}

async function fixture(t: TestContext, options: MockHostOptions = {}, beforeAckWrite?: () => Promise<void>) {
  const dir = mkdtempSync('/tmp/drift-worker-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function script(name: string, body: string) {
    const path = join(dir, name);
    writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o700 });
    return path;
  }
  const path = join(dir, 'drift.json');
  // Change the outcomes without rewriting a just-run executable or changing its argv.
  const resultSwitch = `ORCA_TEST_${basename(dir).replaceAll('-', '_')}`;
  const whenChanged = (body: string) => `if [ "$${resultSwitch}" = 1 ]; then ${body}; fi\n`;
  function changeResults() {
    t.after(() => { delete process.env[resultSwitch]; });
    process.env[resultSwitch] = '1';
  }
  const drift = script('drift', whenChanged('printf "something else\\n"; exit 1') + 'printf "out of date\\n"; exit 1');
  const owns = script('ok', 'printf "current\\n"');
  const checks: TestCheck[] = [
    { id: 'files', label: 'Files', argv: [owns], everyMinutes: 5 },
    { id: 'pins', label: 'Pins', argv: [drift] },
    { id: 'health', label: 'Health', argv: [script('error', `${whenChanged('exit 0')}printf "unavailable\\n" >&2; exit 2`)] },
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
  const host = mockHost({ capabilities: ['settings:own', 'storage:own'], ...options, settings: { configPath: path } });
  const module = beforeAckWrite ? { ...worker, default: (orca: OrcaWorkerApi) => worker.default({
    ...orca, storage: { ...orca.storage, async set(key, value) {
      // Hold the ack write outside the host so unrelated kit acts can settle.
      if (key === ackKey) await beforeAckWrite();
      return orca.storage.set(key, value);
    } },
  }) } : worker;
  const mount = () => mountWorker(module, { host, commands: ['drift.show', 'drift.runAll'] });
  let mounted = await mount();
  t.after(() => mounted.deactivate());
  async function state() { return await mounted.request('drift.state', {}) as DriftModel; }
  async function tick(ms: number) { t.mock.timers.tick(ms); await setImmediate(); }
  async function settled(phase = 'checks') {
    const deadline = performance.now() + 2_000;
    while (true) {
      const latest = await state();
      const running = latest.checks.filter(check => check.running);
      if (running.length === 0) return latest;
      if (performance.now() >= deadline) assert.fail(`${phase} did not settle: ${running.map(check => check.id).join(', ')}`);
      await setTimeout(5, undefined, { signal: t.signal });
    }
  }
  async function acknowledge(row: DriftModel['checks'][number], acknowledged = true) {
    return await mounted.request('drift.acknowledge', { id: row.id, fingerprint: row.fingerprint ?? '', acknowledged }) as DriftModel;
  }
  async function restart() {
    await mounted.deactivate();
    mounted = await mount();
  }
  return { configure, checks, drift, path, host, get mounted() { return mounted; }, state, tick, settled, acknowledge, restart, changeResults };
}

test('restores matching failures on restart, then forgets changed and clean results', { timeout: 3000 }, async t => {
  const f = await fixture(t);
  await f.tick(30_000);
  const original = await f.settled('initial checks');
  const [ok, drift, error] = original.checks;
  assert.ok(ok && drift && error);
  assert.equal((await f.acknowledge(ok)).status.text, 'drift 1 ?1');
  await f.acknowledge(error);
  const green = await f.acknowledge(drift);
  assert.equal(green.status.text, 'drift ok');
  assert.equal(checkAt(green.checks, 1).result, 'drift');
  assert.equal(checkAt(green.checks, 1).acknowledged, true);
  assert.deepEqual(f.host.data().storage[ackKey], [
    { id: error.id, fingerprint: error.fingerprint, at: green.now },
    { id: drift.id, fingerprint: drift.fingerprint, at: green.now },
  ]);
  const history = f.host.data().storage[historyKey] as { id: string; rows: unknown[] }[];
  assert.deepEqual(Object.fromEntries(history.map(({ id, rows }) => [id, rows])), Object.fromEntries(original.checks.map(check => [
    check.id, [{ result: check.result, at: check.lastRunAt }],
  ])));

  await f.restart();
  assert.equal((await f.state()).status.tone, 'neutral');
  await f.tick(30_000);
  const restored = await f.settled('checks after restart');
  assert.equal(restored.status.tone, 'success');
  assert.equal(checkAt(restored.checks, 1).acknowledged, true);
  assert.equal(checkAt(restored.checks, 2).acknowledged, true);

  f.changeResults();
  await f.mounted.request('drift.run', {});
  const changed = await f.settled('checks after changing outcomes');
  assert.equal(changed.status.text, 'drift 1');
  assert.equal(checkAt(changed.checks, 1).outputTail, 'something else');
  assert.notEqual(checkAt(changed.checks, 1).fingerprint, drift.fingerprint);
  assert.equal(checkAt(changed.checks, 2).result, 'ok');
  assert.ok(changed.checks.every(row => !row.acknowledged));
  assert.equal((await f.acknowledge(drift)).status.text, 'drift 1'); // Stale panel action.
  await f.restart(); // Also waits for the automatic clears to reach storage.
  assert.deepEqual(f.host.data().storage[ackKey], []);
});

test('keeps an acknowledgement through an unchanged reload, but not a replacement in flight', { timeout: 3000 }, async t => {
  const f = await fixture(t);
  await f.tick(30_000);
  const original = await f.settled();
  await f.acknowledge(checkAt(original.checks, 1));
  f.configure(f.checks, 1);
  await f.tick(30_000);
  assert.equal(checkAt((await f.state()).checks, 1).acknowledged, true);

  const running = await f.mounted.request('drift.run', { id: 'pins' }) as DriftModel;
  assert.equal(checkAt(running.checks, 1).running, true);
  assert.equal(checkAt(running.checks, 1).acknowledged, true);
  f.configure([{ ...checkAt(f.checks, 1), label: 'New pins' }]);
  await f.tick(60_000);
  const replacement = await f.settled();
  assert.equal(checkAt(replacement.checks, 0).label, 'New pins');
  assert.equal(checkAt(replacement.checks, 0).fingerprint, checkAt(original.checks, 1).fingerprint);
  assert.equal(replacement.status.text, 'drift 1');
  await f.restart();
  assert.deepEqual(f.host.data().storage[ackKey], []);
});

test('serialises writes and restores after an in-flight write on worker handoff', { timeout: 3000 }, async t => {
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  let writes = 0;
  const f = await fixture(t, {}, async () => { if (++writes === 1) await delayed; });
  await f.tick(30_000);
  const row = checkAt((await f.settled()).checks, 1);
  const ack = f.acknowledge(row);
  try {
    await setImmediate();
    assert.equal(writes, 1);
    const unack = f.acknowledge(row, false);
    await setImmediate();
    assert.equal(writes, 1);
    const restart = f.restart();
    await setImmediate();
    assert.deepEqual(f.host.callsOf('storage.get'), [{ key: ackKey }, { key: historyKey }]);
    release();
    await Promise.all([ack, unack, restart]);
    assert.equal(writes, 2);
    assert.deepEqual(f.host.data().storage[ackKey], []);
    await f.tick(30_000);
    assert.equal(checkAt((await f.settled()).checks, 1).acknowledged, undefined);
  } finally {
    release();
    await ack.catch(() => {});
  }
});

test('ignores malformed storage and runs normally after storage errors', { timeout: 3000 }, async t => {
  const f = await fixture(t, { storage: { [ackKey]: [
    null, { id: 'pins', fingerprint: 'wrong', at: 100 }, { id: 'health', fingerprint: 'a'.repeat(64), at: -1 },
  ] } });
  await f.tick(30_000);
  const original = await f.settled();
  assert.equal(original.status.text, 'drift 1 ?1');
  f.host.respond('storage.set', ({ key }: { key: string }) => {
    if (key === ackKey) throw hostError('action_failed');
    return { ok: true };
  });
  assert.equal((await f.acknowledge(checkAt(original.checks, 2))).status.text, 'drift 1');
  assert.ok(f.mounted.logs.includes('could not save drift acknowledgements'));
  f.host.respond('storage.set', { ok: true });
  await f.acknowledge(checkAt(original.checks, 1));
  assert.equal(f.host.callsOf('storage.set').filter(call =>
    call !== null && typeof call === 'object' && 'key' in call && call.key === ackKey).length, 2);
  f.host.respond('storage.get', ({ key }: { key: string }) => {
    if (key === ackKey) throw hostError('action_failed');
    return { value: f.host.data().storage[historyKey] ?? null };
  });
  await f.restart();
  await f.tick(30_000);
  assert.equal((await f.settled()).status.text, 'drift 1 ?1');
  assert.ok(f.mounted.logs.includes('could not read drift acknowledgements'));
});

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
  writeFileSync(checkAt(checkAt(f.checks, 2).argv, 0), `#!/bin/sh\nprintf '%s\\n' '${'x'.repeat(350)}' >&2\nexit 2\n`);
  await f.tick(30_000);
  const model = await f.settled();
  assert.match(checkAt(model.checks, 2).outputTail, /x{350}/);
  const status = f.host.callsOf('statusBar.update').at(-1) as DriftModel['status'];
  assert.equal(status.text, 'drift 1 ?1');
  assert.ok(status.tooltip.length <= 256);
  assert.match(status.tooltip, /Pins:.*\nHealth:.*\nupdated 08:00$/);
  assert.deepEqual(f.mounted.refusals, []);
});

test('manual requests deduplicate running and queued work and return before completion', { timeout: 3000 }, async t => {
  const f = await fixture(t);
  const initial = await f.mounted.request('drift.run', { id: 'pins' }) as DriftModel;
  assert.equal(checkAt(initial.checks, 1).running, true);
  assert.equal(checkAt(initial.checks, 1).lastRunAt, null);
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
  f.configure([checkAt(f.checks, 0), { ...checkAt(f.checks, 1), label: 'Updated pins' }, checkAt(f.checks, 2)]);
  await f.tick(30_000);
  const reloaded = await f.settled();
  assert.deepEqual(reloaded.checks[0], initial.checks[0]);
  assert.deepEqual(reloaded.checks[2], initial.checks[2]);
  assert.equal(checkAt(reloaded.checks, 1).label, 'Updated pins');
  assert.equal(checkAt(reloaded.checks, 1).lastRunAt, initial.now + 30_000);
  assert.ok(f.mounted.posts.some(post => (post.payload as DriftModel).checks.some(row =>
    row.label === 'Updated pins' && row.result === 'never-run')));
  await f.tick(270_000);
  const next = await f.settled();
  assert.equal(checkAt(next.checks, 0).lastRunAt, initial.now + 300_000);
  assert.equal(checkAt(next.checks, 2).lastRunAt, checkAt(initial.checks, 2).lastRunAt);
});

test('reload discards in-flight results and cancels stale queued runs', { timeout: 3000 }, async t => {
  const f = await fixture(t);
  f.configure(f.checks, 1);
  await f.tick(60_000);
  await f.settled();
  const logStart = f.mounted.logs.length;
  const posting = f.mounted.posts.length;
  await f.mounted.request('drift.run', {});
  f.configure([{ ...checkAt(f.checks, 0), label: 'New files', argv: [f.drift] }], 2);
  await f.tick(60_000);
  const current = await f.state();
  assert.deepEqual(current.checks.map(row => row.label), ['New files']);
  assert.equal(checkAt((await f.settled()).checks, 0).result, 'drift');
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
  f.configure([checkAt(f.checks, 0)]);
  await f.tick(60_000);
  assert.equal((await f.settled()).status.text, 'drift ok');
});

test('keeps saved history through an invalid path but not a different valid path', { timeout: 3000 }, async t => {
  const f = await fixture(t);
  await f.tick(30_000);
  const original = checkAt((await f.settled()).checks, 1);
  assert.ok(original.history?.length);
  assert.equal(checkAt((await f.acknowledge(original)).checks, 1).acknowledged, true);
  const saved = f.host.data().storage[historyKey];

  const badPath = `${f.path}.missing`;
  f.host.respond('settings.get', { settings: { configPath: badPath } });
  await f.tick(30_000);
  const invalid = await f.state();
  assert.ok(invalid.configError?.includes(badPath));
  assert.deepEqual(f.host.data().storage[ackKey], []);
  assert.deepEqual(f.host.data().storage[historyKey], saved, 'an invalid path must not erase saved history');

  f.host.respond('settings.get', { settings: { configPath: f.path } });
  await f.mounted.request('drift.reload', {});
  const recovered = checkAt((await f.settled()).checks, 1);
  assert.deepEqual(recovered.history?.slice(0, -1), original.history);
  assert.equal(recovered.acknowledged, undefined);

  const otherPath = `${f.path}.other`;
  copyFileSync(f.path, otherPath);
  f.host.respond('settings.get', { settings: { configPath: otherPath } });
  await f.tick(60_000);
  const switched = await f.state();
  assert.equal(switched.configError, null);
  assert.equal(checkAt(switched.checks, 1).id, original.id);
  assert.equal(checkAt(switched.checks, 1).history, undefined);
  assert.deepEqual(f.host.data().storage[historyKey], []);
});

test('restores saved history after starting with an invalid path', { timeout: 3000 }, async t => {
  const rows = [{ result: 'ok', at: 0 }];
  const f = await fixture(t, { storage: { [historyKey]: [{ id: 'pins', rows }] } });
  const badPath = `${f.path}.missing`;
  f.host.respond('settings.get', { settings: { configPath: badPath } });
  await f.restart();
  assert.ok((await f.state()).configError?.includes(badPath));

  f.host.respond('settings.get', { settings: { configPath: f.path } });
  await f.mounted.request('drift.reload', {});
  const recovered = checkAt((await f.settled()).checks, 1);
  assert.deepEqual(recovered.history?.slice(0, -1), rows, 'an invalid startup path must not become the history baseline');
});

test('advancing the scheduler clock does not time out real commands', { timeout: 3000 }, async t => {
  const f = await fixture(t);
  t.mock.timers.tick(30_000);
  // Cross the default five-minute command deadline before yielding to real child I/O.
  t.mock.timers.tick(300_000);
  const completed = await f.settled();
  assert.deepEqual(completed.checks.map(row => [row.result, row.exitCode, row.outputTail]), [
    ['ok', 0, 'current'], ['drift', 1, 'out of date'], ['error', 2, 'unavailable'],
  ]);
});
