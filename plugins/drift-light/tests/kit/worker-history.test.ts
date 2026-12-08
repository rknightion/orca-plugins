import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { mockHost, mountWorker } from 'orca/testing';
import type { OrcaWorkerApi } from 'orca/worker';
import type { DriftModel, HistoryRow } from '../../src/protocol.ts';
import * as worker from '../../src/worker.ts';

const key = 'drift.history';

test('stores only current completions, including identical results in one millisecond, and restores in write order',
  { timeout: 5000 }, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'drift-history-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const config = join(dir, 'checks.json');
    const fix = 'printf "manual fix"';
    writeFileSync(config, JSON.stringify({ orcaCli: 'orca', checks: [
      { id: 'pins', label: 'Pins', group: 'Build hosts', fix, argv: ['/bin/sh', '-c', 'printf "fixture drift"; exit 1'] },
    ] }), { mode: 0o600 });
    const now = 1_700_000_000_000;
    t.mock.timers.enable({ apis: ['Date'], now }); // Do not mock subprocess timeouts.
    const initial: HistoryRow[] = Array.from({ length: 24 }, (_, at) => ({ result: 'ok', at }));
    let release!: () => void;
    const delayed = new Promise<void>(resolve => { release = resolve; });
    let writes = 0;
    const host = mockHost({ capabilities: ['settings:own', 'storage:own'], settings: { configPath: config },
      storage: { [key]: [{ id: 'pins', rows: initial }] } });
    const mount = () => mountWorker({ ...worker, default: (orca: OrcaWorkerApi) => worker.default({
      ...orca, storage: { ...orca.storage, async set(name, value) {
        // Delay before entering the host so the kit can settle other acts while this write waits.
        if (name === key && ++writes === 1) await delayed;
        return orca.storage.set(name, value);
      } },
    }) }, { host });
    let mounted = await mount();
    const state = async () => {
      const check = (await mounted.request('drift.state', {}) as DriftModel).checks[0];
      assert.ok(check);
      return check;
    };
    const run = async () => {
      const check = (await mounted.request('drift.run', { id: 'pins' }) as DriftModel).checks[0];
      assert.ok(check);
      return check;
    };
    async function settled() {
      const deadline = performance.now() + 2000;
      do {
        const check = await state();
        if (!check.running) return check;
        await setImmediate();
      } while (performance.now() < deadline);
      assert.fail('fixture check did not complete');
    }
    try {
      assert.deepEqual((await state()).history, initial);
      assert.equal((await state()).result, 'never-run');
      assert.equal((await state()).group, 'Build hosts');
      assert.equal((await state()).fix, fix);
      const pending = await run();
      assert.equal(pending.running, true);
      assert.deepEqual(pending.history, initial);
      await run(); // Does not enqueue a duplicate.
      const first = await settled();
      const completed: HistoryRow = { result: 'drift', at: now };
      assert.deepEqual(first.history, [...initial.slice(1), completed]);
      assert.equal(first.outputTail, 'fixture drift');
      assert.ok(first.fingerprint);
      const ack = mounted.request('drift.acknowledge', { id: 'pins', fingerprint: first.fingerprint, acknowledged: true });
      assert.deepEqual((await state()).history, first.history);
      assert.deepEqual((await run()).history, first.history);
      assert.deepEqual((await settled()).history, [...initial.slice(2), completed, completed]);
      assert.equal(writes, 1); // The second write must wait for the first one.
      await mounted.deactivate();
      const restarted = mount();
      try {
        await setImmediate();
        assert.deepEqual(host.callsOf('storage.get'), [{ key: 'drift.acknowledgements' }, { key }]);
      } finally {
        release();
        mounted = await restarted;
        await ack;
      }
      const expected = [...initial.slice(2), completed, completed];
      assert.equal(writes, 2);
      assert.deepEqual(host.data().storage[key], [{ id: 'pins', rows: expected }]);
      assert.deepEqual((await state()).history, expected);
      assert.equal((await state()).result, 'never-run');
    } finally {
      release();
      await mounted.deactivate();
    }
  });
