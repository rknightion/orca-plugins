import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { mockHost, mountWorker } from 'orca/testing';
import type { BoardModel } from '../../src/protocol.ts';
import * as workerModule from '../../src/worker.ts';

test('polls both health sources, batches only live repositories, and removes stale warnings', { timeout: 9_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'board-health-'));
  const cli = join(dir, 'read-example');
  const configPath = join(dir, 'config.json');
  const paths = ['/example/map', '/example/park'];
  const id = 'run-20300101-1';
  const set = (name: string, value: unknown) => writeFileSync(join(dir, `${name}.json`), JSON.stringify(value), { mode: 0o600 });
  const calls = join(dir, 'branch-calls');
  writeFileSync(calls, '');
  writeFileSync(cli, `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const root = path.dirname(process.argv[1]);
const load = name => fs.readFileSync(path.join(root, name + '.json'));
if (args[0] === 'api' && args[3]?.includes('defaultBranchRef')) {
  const names = args.filter(arg => /^name[0-9]+=/.test(arg)).map(arg => arg.split('=')[1]);
  fs.appendFileSync(path.join(root, 'branch-calls'), JSON.stringify(names) + '\\n');
  const data = Object.fromEntries(names.map((name, i) => ['r' + i, {defaultBranchRef: {name: 'trunk', target: {
    oid: 'example-oid', committedDate: '2030-01-01T00:00:00Z', statusCheckRollup: {state: name === 'map' ? 'FAILURE' : 'PENDING'},
  }}}]));
  process.stdout.write(JSON.stringify({data}));
} else {
  const name = args[0] === 'worktree' ? 'agents' : args[0] === 'run-status' ? args.at(-1).split('/').at(-1)
    : args[0] === '--format' ? args[2] : 'pulls';
  process.stdout.write(load(name));
}
`, { mode: 0o700 });
  const cfg = { orcaCli: cli, agentHistoryCli: cli, ghCli: cli, owners: [], environments: ['example'],
    rateLimitWarnPercent: 70, runStatus: { example: [cli, 'run-status', '--json'] } };
  set('config', cfg);
  set('agents', { result: { worktrees: paths.map((path, i) => ({ worktreeId: `tree-${i}`, path, displayName: 'Example',
    agents: [{ paneKey: 'pane', conversationName: `pi loop ${id}`, state: 'working' }], })) } });
  const writeRuns = (closed: boolean) => {
    for (const path of paths) {
      const name = path.split('/').at(-1);
      assert.ok(name);
      set(name, { version: 1, checkout: path, repo: `example/${name}`, run: { id, dir: `${path}/codex/${id}`,
        protocol: 'v5', startedAt: new Date().toISOString(), unattended: false, closed, needsYou: [], needsYouAt: null,
        parked: [], closeout: null, lastMergedAt: null } });
    }
  };
  writeRuns(false);
  set('loops', []);
  set('ps', []);
  set('pulls', { data: { search: { issueCount: 0, nodes: [] } } });
  set('sql', [{ agent: 'example', limit_id: 'example-cap', window_kind: 'short', used_percent: 75,
    resets_at: null, plan_type: null, window_minutes: 300, ts: new Date().toISOString() }]);
  const host = mockHost({ capabilities: ['settings:own', 'notifications:show'], settings: { configPath } });
  const mounted = await mountWorker(workerModule, { host, commands: ['board.show', 'board.refresh'] });
  async function until(predicate: (model: BoardModel) => boolean) {
    const deadline = performance.now() + 3000;
    do {
      const model = await mounted.request('board.state', {}) as BoardModel;
      if (predicate(model)) return model;
      await setImmediate();
    } while (performance.now() < deadline);
    assert.fail('board did not settle at the requested health state');
  }
  const readCalls = () => readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const settled = (model: BoardModel) => [...Object.values(model.agents), ...Object.values(model.runStatus ?? {}),
    model.loops, model.pulls, model.costs, model.rateLimits, model.defaultBranches].every(source => !source?.running);
  try {
    await until(model => settled(model) && model.runningCards?.length === 2 && model.defaultBranches?.status === 'ok');
    await mounted.request('board.refresh', {});
    const live = await until(model => settled(model) && model.defaultBranches?.rows.length === 2);
    assert.deepEqual(readCalls().at(-1), ['map', 'park']);
    assert.equal(live.rateLimits?.warnPercent, 70);
    assert.equal(live.rateLimits?.loopRunning, true);
    assert.equal(live.rateLimits?.rows[0]?.usedPercent, 75);
    assert.equal(live.status.tone, 'danger');
    assert.match(live.status.tooltip, /main red: example\/map/);
    assert.doesNotMatch(live.status.tooltip, /main red: example\/park/);

    writeRuns(true);
    await mounted.request('board.refresh', {});
    const closed = await until(model => settled(model) && model.runningCards?.length === 0 && model.rateLimits?.loopRunning === false);
    assert.equal(closed.defaultBranches, undefined);
    assert.equal(closed.status.tone, 'neutral');
    const count = readCalls().length;
    await mounted.request('board.refresh', {});
    await until(settled);
    assert.equal(readCalls().length, count, 'no default-branch command when no running repo remains');
  } finally {
    await mounted.deactivate();
    rmSync(dir, { recursive: true, force: true });
  }
});
