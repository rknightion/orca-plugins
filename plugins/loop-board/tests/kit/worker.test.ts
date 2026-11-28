import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { mockHost, mountWorker } from 'orca/testing';
import type { BoardModel } from '../../src/protocol.ts';
import * as main from '../../src/worker.ts';

const now = Date.UTC(2030, 0, 1, 12);
const agents = (state: string, workspace = 'Example workspace') => ({ result: { worktrees: [{
  worktreeId: 'tree-1', displayName: workspace,
  agents: [{ paneKey: 'pane-1', state: 'working', mainAgent: { state: 'done' },
    subagents: [{ id: 'lane-1', description: 'Example lane', state }] }],
}] } });
const loops = (id: number) => [{ loop_run_id: id, status: 'running', repo_slug: 'example/demo',
  launch_ts: new Date(now).toISOString(), wall_s: 0, lanes: 1, commits: 0, tool_errors: 0 }];
const pulls = (title: string) => ({ data: { search: { issueCount: 2, nodes: [{
  number: 7, title, url: 'https://github.com/example/demo/pull/7', isDraft: false,
  repository: { nameWithOwner: 'example/demo' }, autoMergeRequest: null, reviews: { nodes: [] },
  commits: { nodes: [{ commit: { oid: 'abcd', statusCheckRollup: { state: 'SUCCESS', contexts: { nodes: [{
    __typename: 'CheckRun', completedAt: new Date(now - 20 * 60_000).toISOString(),
  }] } } } }] },
}] } } });

async function awaitValue<T>(read: () => T | undefined | Promise<T | undefined>, reason: string): Promise<T> {
  const deadline = performance.now() + 4000;
  do {
    const value = await read();
    if (value !== undefined) return value;
    await setImmediate();
  } while (performance.now() < deadline);
  assert.fail(reason);
}

async function fixture(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now });
  const dir = mkdtempSync(join(tmpdir(), 'loop-board-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = join(dir, 'example-cli');
  // Use executable fixtures so kit tests cross the real runner boundary, never a live CLI.
  writeFileSync(cli, `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const root = path.dirname(process.argv[1]);
const args = process.argv.slice(2);
const source = args[0] === 'worktree' ? args[3] : args[0] === '--format' ? 'loops'
  : args[0] === 'api' ? 'pulls' : args[0] === 'plugin' ? args[1] : '';
const file = name => path.join(root, name);
fs.appendFileSync(file('starts-' + source), JSON.stringify(args) + '\\n');
const hold = file('hold-' + source);
const output = fs.readFileSync(file(source + '.json'));
if (!fs.existsSync(hold)) process.stdout.write(output);
else {
  const watcher = fs.watch(root, release);
  const deadline = setTimeout(() => { watcher.close(); process.exitCode = 1; }, 5000);
  function release() {
    if (fs.existsSync(hold)) return;
    watcher.close(); clearTimeout(deadline); process.stdout.write(output);
  }
  release();
}
`, { mode: 0o700 });
  const set = (name: string, value: unknown) => writeFileSync(join(dir, `${name}.json`), JSON.stringify(value), { mode: 0o600 });
  set('alpha', agents('blocked'));
  set('beta', agents('done', 'Other workspace'));
  set('loops', loops(1));
  set('pulls', pulls('Example change'));
  set('list', { result: { plugins: [
    { pluginKey: 'local.loop-board', status: 'running', isDev: true },
    { pluginKey: 'example.loop-board', status: 'running', isDev: false },
  ] } });
  set('open', {});
  const configPath = join(dir, 'config.json');
  const config = { orcaCli: cli, environments: ['alpha', 'beta'], agentHistoryCli: cli, ghCli: cli, owners: ['example'] };
  set('config', config);
  const host = mockHost({ capabilities: ['settings:own'], settings: { configPath } });
  const worker = await mountWorker(main, { host, commands: ['board.refresh', 'board.show'] });
  t.after(() => worker.deactivate());
  const state = async () => await worker.request('board.state', {}) as BoardModel;
  const wait = async (predicate: (model: BoardModel) => boolean, reason: string) => {
    try {
      return await awaitValue(async () => {
        const model = await state();
        return predicate(model) ? model : undefined;
      }, reason);
    } catch (error) {
      throw new Error(`${reason}; last model: ${JSON.stringify(await state())}`, { cause: error });
    }
  };
  const ready = () => wait(model => model.agents.alpha?.status === 'ok' && model.agents.beta?.status === 'ok'
    && model.loops?.status === 'ok' && model.pulls?.status === 'ok', 'all four first polls should succeed');
  const calls = (source: string): string[][] => {
    const file = join(dir, `starts-${source}`);
    return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  };
  const hold = (source: string) => writeFileSync(join(dir, `hold-${source}`), '');
  const release = (source: string) => rmSync(join(dir, `hold-${source}`));
  const statusCalls = () => host.callsOf('statusBar.update') as BoardModel['status'][];
  return { set, config, configPath, worker, state, wait, ready, calls, hold, release, statusCalls };
}

test('publishes amber then red for a waiting lane and ages the same pull row between polls', async t => {
  const f = await fixture(t);
  const first = await f.ready();
  assert.equal(first.status.text, '2 working · 1 blocked');
  assert.equal(first.status.tone, 'warning');
  assert.equal(first.pulls?.rows[0].greenForMinutes, 20);
  assert.equal(first.pulls?.rows[0].overdue, false);
  assert.equal(first.pullsTotal, 2);
  assert.ok(f.statusCalls().some(s => s.tone === 'warning' && s.text === first.status.text));
  f.set('alpha', agents('waiting'));
  for (let i = 1; i <= 3; i++) {
    t.mock.timers.tick(20_000);
    await f.wait(m => m.agents.alpha.lastOkAt === now + i * 20_000, 'scheduled agent poll');
  }
  const aged = await f.state();
  assert.equal(aged.agents.alpha.rows[0].needsInputSince, now);
  assert.equal(aged.status.tone, 'danger');
  assert.match(aged.status.tooltip, /Example lane blocked for 1m/);
  assert.equal(aged.pulls?.rows[0].greenForMinutes, 21);
  assert.equal(aged.pulls?.rows[0].overdue, true);
  assert.equal(f.calls('pulls').length, 1);
  const published = f.worker.posts.at(-1);
  assert.equal(published?.event, 'board.changed');
  assert.equal((published?.payload as BoardModel).pulls?.rows[0].greenForMinutes, 21);
  assert.ok(f.statusCalls().some(s => s.tone === 'danger' && s.text === '2 working · 1 blocked · 1 PR'));
  assert.deepEqual(f.worker.refusals, []);
});

test('retains failed source rows while the other sources refresh and skips a busy source', async t => {
  const f = await fixture(t);
  const first = await f.ready();
  f.set('alpha', { result: {} });
  f.set('beta', agents('future-state'));
  f.set('loops', loops(2));
  f.set('pulls', pulls('Second change'));
  f.hold('alpha');
  t.mock.timers.tick(10_000);
  const refreshing = await f.worker.request('board.refresh', {}) as BoardModel;
  assert.equal(refreshing.agents.alpha.running, true);
  await awaitValue(() => f.calls('alpha').length === 2 ? true : undefined, 'held agent process started');
  const updated = await f.wait(m => m.agents.beta.lastOkAt === now + 10_000 && m.loops?.rows[0]?.id === 2
    && m.pulls?.rows[0]?.title === 'Second change', 'unrelated sources must finish while alpha is held');
  assert.equal(updated.agents.beta.rows[0].subagents[0].state, 'unknown');
  assert.equal(updated.status.tone, 'warning');
  assert.equal(updated.agents.beta.error, 'unknown state "future-state"');
  assert.match(updated.status.tooltip, /agents \(beta\): unknown state "future-state"/);
  assert.equal(await f.worker.command('board.refresh'), 'refreshing 3 sources');
  t.mock.timers.tick(10_000);
  f.release('alpha');
  const failure = await f.wait(m => m.agents.alpha.status === 'failing', 'held agent poll should report parse failure');
  assert.equal(f.calls('alpha').length, 2);
  assert.deepEqual(failure.agents.alpha.rows, first.agents.alpha.rows);
  assert.equal(failure.agents.alpha.lastOkAt, now);
  assert.equal(failure.agents.alpha.failingSince, now + 20_000);
  assert.match(failure.agents.alpha.error ?? '', /output not understood: \$\.result\.worktrees/);
  assert.match(failure.status.tooltip, /agents \(alpha\) source failing/);
  assert.ok(f.worker.logs.some(line => /^source agents\/alpha: failing 1 rows \d+ms$/.test(line)));
  assert.equal(await f.worker.command('board.show'), 'Opened Loop board');
  assert.deepEqual(f.calls('open'), [['plugin', 'open', 'example.loop-board', '--panel', 'board']]);
  assert.deepEqual(f.worker.refusals, []);
});

test('bounds a long status tooltip without losing the update time', async t => {
  const f = await fixture(t);
  await f.ready();
  const workspace = '😀'.repeat(150);
  f.set('alpha', agents('blocked', workspace));
  t.mock.timers.tick(20_000);
  const updated = await f.wait(m => m.agents.alpha.rows[0]?.workspace === workspace, 'long workspace should be published');
  const tooltip = updated.status.tooltip;
  assert.ok(tooltip.length <= 256, `tooltip is ${tooltip.length} UTF-16 code units`);
  assert.match(tooltip, /^😀/u);
  assert.doesNotMatch(tooltip, /[\uD800-\uDFFF]/u);
  assert.match(tooltip, /\nupdated \d{2}:\d{2}$/);
  assert.equal(f.statusCalls().at(-1)?.tooltip, tooltip);
  assert.deepEqual(f.worker.refusals, []);
});

test('stops sources on invalid reload, ignores old results, and starts the repaired config', async t => {
  const f = await fixture(t);
  await f.ready();
  t.mock.timers.tick(60_000);
  await f.wait(m => !m.agents.alpha.running && !m.agents.beta.running, 'initial scheduled polls settle');
  t.mock.timers.tick(50_000);
  await f.wait(m => !m.agents.alpha.running && !m.agents.beta.running, 'scheduled agent polls settle');
  const previousStarts = f.calls('alpha').length;
  f.hold('alpha');
  await f.worker.request('board.refresh', {});
  await awaitValue(() => f.calls('alpha').length === previousStarts + 1 ? true : undefined, 'old agent process started');
  f.set('config', { ...f.config, environments: [] });
  utimesSync(f.configPath, new Date(now), new Date(now));
  t.mock.timers.tick(10_000);
  const invalid = await f.wait(m => m.configError !== null, 'invalid reload must replace the configuration');
  assert.equal(invalid.status.text, 'config error');
  assert.equal(invalid.status.tone, 'danger');
  assert.match(invalid.configError ?? '', /expected non-empty array/);
  assert.deepEqual(invalid.agents, {});
  assert.equal(invalid.loops, null);
  assert.equal(await f.worker.command('board.refresh'), 'refreshing 0 sources');
  const posts = f.worker.posts.length;
  const alphaLogCount = () => f.worker.logs.filter(line => line.startsWith('source agents/alpha:')).length;
  const logs = alphaLogCount();
  f.release('alpha');
  await awaitValue(() => alphaLogCount() > logs ? true : undefined, 'old agent process should finish');
  assert.equal(f.worker.posts.length, posts, 'discarded poll must not publish');
  const started = f.calls('alpha').length;
  t.mock.timers.tick(20_000);
  assert.equal(f.calls('alpha').length, started);
  f.set('config', { ...f.config, environments: ['beta'], agentHistoryCli: undefined, ghCli: undefined });
  utimesSync(f.configPath, new Date(now + 60_000), new Date(now + 60_000));
  t.mock.timers.tick(40_000);
  const repaired = await f.wait(m => m.agents.beta?.status === 'ok' && !m.configError, 'repaired config starts sources');
  assert.deepEqual(Object.keys(repaired.agents), ['beta']);
  assert.equal(repaired.pulls, null);
  assert.equal(f.calls('alpha').length, started);
});
