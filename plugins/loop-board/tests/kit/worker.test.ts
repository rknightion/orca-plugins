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

const runId = 'run-20300101-1';
const firstCheckout = "/example/one; echo 'literal $HOME'";
const secondCheckout = '/example/two';
const checkoutAgents = () => ({ result: { worktrees: [firstCheckout, secondCheckout, '/example/ordinary'].map((path, i) => ({
  worktreeId: `tree-${i}`, path, displayName: 'Same workspace', repo: 'example/demo',
  agents: [{ paneKey: 'pane-1', state: 'working', parentPaneKey: null, mainAgent: { state: 'done' },
    conversationName: i === 2 ? 'Work on the plugin' : `pi loop ${runId}`, stateStartedAt: now - 60 * 60_000 }],
})) } });
const runStatus = (checkout: string, what: string, overrides = {}) => ({ version: 1, checkout, repo: 'example/demo', run: {
  id: runId, dir: `${checkout}/codex/${runId}`, protocol: 'v5', startedAt: new Date(now).toISOString(),
  unattended: false, closed: false, needsYou: [{ lane: 'build', pr: 12, what }], needsYouAt: null,
  parked: [], closeout: null, lastMergedAt: null, ...overrides,
} });

async function fixture(t: TestContext, withRunStatus = false, options: {
  holdSecond?: boolean;
  notifyLoopDone?: boolean;
  notifyNeedsYou?: boolean;
} = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now });
  const dir = mkdtempSync(join(tmpdir(), 'loop-board-'));
  const cli = join(dir, 'example-cli');
  // Use executable fixtures so kit tests cross the real runner boundary, never a live CLI.
  writeFileSync(cli, `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const root = path.dirname(process.argv[1]);
const args = process.argv.slice(2);
const source = args[0] === 'worktree' ? args[3] : args[0] === '--format' ? args[2]
  : args[0] === 'api' ? args[3]?.includes('defaultBranchRef') ? 'branches' : 'pulls' : args[0] === 'plugin' ? args[1]
  : args[0] === 'run-status' ? args.at(-1) === ${JSON.stringify(firstCheckout)} ? 'status-one'
    : args.at(-1) === ${JSON.stringify(secondCheckout)} ? 'status-two' : 'unexpected-status' : '';
const file = name => path.join(root, name);
fs.appendFileSync(file('starts-' + source), JSON.stringify(args) + '\\n');
const hold = file('hold-' + source);
const output = source === 'branches' ? JSON.stringify({ data: Object.fromEntries(args.filter(value => /^name[0-9]+=/.test(value))
  .map((_, i) => ['r' + i, {defaultBranchRef: {name: 'main', target: {oid: 'abcd', committedDate: '2030-01-01T00:00:00Z', statusCheckRollup: {state: 'SUCCESS'}}}}])) })
  : fs.readFileSync(file(source + '.json'));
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
  set('alpha', withRunStatus ? checkoutAgents() : agents('blocked'));
  if (withRunStatus) {
    set('status-one', runStatus(firstCheckout, 'Approve the first change'));
    set('status-two', runStatus(secondCheckout, 'Approve the second change'));
  }
  set('beta', agents('done', 'Other workspace'));
  set('loops', loops(1));
  set('ps', []);
  set('sql', []);
  set('pulls', pulls('Example change'));
  set('list', { result: { plugins: [
    { pluginKey: 'local.loop-board', status: 'running', isDev: true },
    { pluginKey: 'example.loop-board', status: 'running', isDev: false },
  ] } });
  set('open', {});
  const configPath = join(dir, 'config.json');
  const config = { orcaCli: cli, environments: ['alpha', 'beta'], agentHistoryCli: cli, ghCli: cli, owners: ['example'],
    notifyLoopDone: options.notifyLoopDone, notifyNeedsYou: options.notifyNeedsYou,
    ...(withRunStatus ? { runStatus: { alpha: [cli, 'run-status', '--json'] } } : {}) };
  set('config', config);
  if (options.holdSecond) writeFileSync(join(dir, 'hold-status-two'), '');
  const host = mockHost({ capabilities: ['settings:own', 'notifications:show'], settings: { configPath } });
  const worker = await mountWorker(main, { host, commands: ['board.refresh', 'board.show'] });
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
  t.after(async () => {
    try {
      // A test can observe one source before its sibling has started writing its fixture log.
      await wait(model => [...Object.values(model.agents), ...Object.values(model.runStatus ?? {}), model.loops, model.pulls,
        model.costs, model.rateLimits, model.defaultBranches].every(source => !source?.running), 'fixture sources settle before cleanup');
    } finally {
      await worker.deactivate();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  const ready = () => wait(model => model.agents.alpha?.status === 'ok' && model.agents.beta?.status === 'ok'
    && model.loops?.status === 'ok' && model.pulls?.status === 'ok' && model.costs?.status === 'ok'
    && model.rateLimits?.status === 'ok', 'all six first polls should succeed');
  const calls = (source: string): string[][] => {
    const file = join(dir, `starts-${source}`);
    return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  };
  const hold = (source: string) => writeFileSync(join(dir, `hold-${source}`), '');
  const release = (source: string) => rmSync(join(dir, `hold-${source}`));
  const statusCalls = () => host.callsOf('statusBar.update') as BoardModel['status'][];
  const notifications = () => host.callsOf('notifications.show');
  const refresh = async () => {
    await worker.request('board.refresh', {});
    return wait(model => !Object.values(model.agents).some(s => s.running)
      && !Object.values(model.runStatus ?? {}).some(s => s.running), 'agent and run-status refresh settles');
  };
  return { set, config, configPath, host, worker, state, wait, ready, calls, hold, release, statusCalls, notifications, refresh };
}

test('run-status preserves v5, v5.5 and null and rejects unknown or invalid protocols', async t => {
  const f = await fixture(t, true);
  const initial = await f.wait(m => m.needsYou?.length === 2, 'both v5 runs reach the board');
  const source = (model: BoardModel, path: string) => {
    const result = Object.values(model.runStatus ?? {}).find(s => s.path === path);
    assert.ok(result);
    return result;
  };
  assert.equal(source(initial, firstCheckout).rows[0]?.run?.protocol, 'v5');

  f.set('status-one', runStatus(firstCheckout, 'Review the chart', { protocol: 'v5.5' }));
  f.set('status-two', runStatus(secondCheckout, 'Review the map', { protocol: null }));
  const updated = await f.refresh();
  for (const [path, protocol] of [[firstCheckout, 'v5.5'], [secondCheckout, null]] as const) {
    const current = source(updated, path);
    assert.equal(current.status, 'ok', current.error ?? undefined);
    assert.equal(current.rows[0]?.run?.protocol, protocol);
  }
  assert.ok(updated.needsYou?.some(row => row.reason === 'Review the chart'));

  f.set('status-one', runStatus(firstCheckout, 'Unknown version', { protocol: 'v5.6' }));
  f.set('status-two', runStatus(secondCheckout, 'Wrong type', { protocol: 5.5 }));
  const invalid = await f.refresh();
  for (const path of [firstCheckout, secondCheckout]) {
    const current = source(invalid, path);
    assert.equal(current.status, 'failing');
    assert.match(current.error ?? '', /\$\.run\.protocol:/);
  }
});

test('discovers run-status on the first agent poll and separates same-named checkouts through refresh and reload', async t => {
  const f = await fixture(t, true);
  const first = await f.wait(m => m.needsYou?.length === 2 || m.configError !== null, 'run-status starts without a clock tick');
  assert.equal(first.configError, null);
  assert.match(first.status.text, /2 need you/);
  const sources = Object.values(first.runStatus ?? {});
  assert.equal(sources.length, 2);
  assert.deepEqual(f.calls('status-one'), [['run-status', '--json', firstCheckout]]);
  assert.deepEqual(f.calls('status-two'), [['run-status', '--json', secondCheckout]]);
  assert.deepEqual(f.calls('unexpected-status'), []);
  const initial = first.needsYou?.find(row => row.reason === 'Approve the first change');
  assert.ok(initial);
  assert.notEqual(first.needsYou?.[0]?.key, first.needsYou?.[1]?.key);
  f.hold('status-two');
  f.set('status-one', runStatus(firstCheckout, 'Approve the first change', { unattended: true }));
  f.set('status-two', { version: 7 });
  t.mock.timers.tick(50_000);
  await f.worker.request('board.refresh', {});
  const updated = await f.wait(m => m.needsYou?.length === 3, 'the first checkout refreshes while the second is held');
  assert.equal(updated.needsYou?.find(row => row.key === initial.key)?.firstSeenAt, now);
  await awaitValue(() => f.calls('status-two').length === 2 ? true : undefined, 'held run-status process started');
  await f.worker.request('board.refresh', {});
  assert.equal(f.calls('status-two').length, 2);
  f.set('config', { ...f.config, runStatus: { alpha: [f.config.orcaCli, 'run-status', '--json', '--replacement'] } });
  t.mock.timers.tick(10_000);
  await f.wait(m => m.runStatus?.[initial.checkoutKey]?.status === 'ok'
    && f.calls('status-one').at(-1)?.includes('--replacement') === true, 'replacement for the first checkout runs');
  assert.equal(f.calls('status-two').length, 2, 'reload cannot overlap the held process');
  f.release('status-two');
  const failed = await f.wait(m => Object.values(m.runStatus ?? {}).some(s => s.path === secondCheckout && s.status === 'failing'),
    'the replacement process reports failure');
  assert.equal(f.calls('status-two').length, 3);
  assert.equal(f.calls('status-two').at(-1)?.includes('--replacement'), true);
  const secondSource = Object.values(failed.runStatus ?? {}).find(s => s.path === secondCheckout);
  assert.ok(secondSource);
  assert.equal(secondSource.rows[0]?.run?.needsYou[0]?.what, 'Approve the second change');
  assert.match(secondSource.error ?? '', /version/);
  assert.match(failed.status.tooltip, /run-status .*source failing/);
  const closeout = { landed: ['Example change'], parked: [], decisions: [] };
  f.set('status-one', runStatus(firstCheckout, 'Approve the first change', { closed: true, closeout }));
  f.set('status-two', runStatus(secondCheckout, 'Approve the second change', {
    startedAt: new Date(now - 4 * 3_600_000).toISOString(), lastMergedAt: new Date(now - 4 * 3_600_000).toISOString(),
  }));
  await f.worker.request('board.refresh', {});
  const recovered = await f.wait(m => m.runStatus?.[initial.checkoutKey]?.rows[0]?.run?.closed === true
    && m.stalls?.some(s => s.kind === 'no-merge') === true, 'closed run is retained as the other checkout recovers');
  assert.deepEqual(recovered.runStatus?.[initial.checkoutKey]?.rows[0]?.run?.closeout, closeout);
  assert.deepEqual(recovered.needsYou?.map(row => row.reason), ['Approve the second change']);
  assert.equal(recovered.stalls?.length, 1);
  assert.equal(recovered.status.tone, 'danger');
  assert.match(recovered.status.tooltip, /No merge for/);
  assert.deepEqual(f.worker.refusals, []);
});

test('notifies only on successful status polls, with staggered checkout seeding and independent dedupe', async t => {
  const f = await fixture(t, true, { holdSecond: true });
  await f.wait(m => m.needsYou?.length === 1, 'first checkout seeds while the second is held');
  assert.deepEqual(f.notifications(), []);
  const initial = runStatus(firstCheckout, 'Approve the first change');
  const updated = runStatus(firstCheckout, 'Review the chart', { unattended: true, parked: [{ title: 'Choose a colour' }] });
  f.set('status-one', updated);
  await f.worker.request('board.refresh', {});
  await f.wait(m => m.needsYou?.length === 3, 'new request, parked item and unattended item reach the board');
  const needs = { title: 'Loop needs you', body: 'Open Loop board for details.' };
  assert.deepEqual(f.notifications(), [needs, needs, needs]);
  f.release('status-two');
  await f.wait(m => m.needsYou?.length === 4, 'late first success seeds the second checkout');
  assert.deepEqual(f.notifications(), [needs, needs, needs]);

  f.set('status-one', { version: 7 });
  f.set('status-two', runStatus(secondCheckout, 'Review the chart'));
  const failed = await f.refresh();
  assert.equal(Object.values(failed.runStatus ?? {}).find(s => s.path === firstCheckout)?.status, 'failing');
  assert.deepEqual(f.notifications(), [needs, needs, needs, needs]);
  f.set('status-one', updated);
  const recovered = await f.refresh();
  assert.equal(Object.values(recovered.runStatus ?? {}).find(s => s.path === firstCheckout)?.status, 'ok');
  assert.deepEqual(f.notifications(), [needs, needs, needs, needs]);
  // Losing and rediscovering a loop root must not discard the notification history.
  f.set('alpha', agents('done'));
  const removed = await f.refresh();
  assert.deepEqual(removed.runStatus, {});
  f.set('alpha', checkoutAgents());
  f.set('status-one', initial);
  await f.refresh();
  f.set('status-one', updated);
  await f.refresh();
  assert.deepEqual(f.notifications(), [needs, needs, needs, needs]);

  f.set('status-one', runStatus(firstCheckout, 'Review the chart', { closed: true, closeout: {
    landed: ['Example merge'], parked: ['An example item'], decisions: ['An example choice', 'Another choice'],
  } }));
  const closed = await f.refresh();
  assert.equal(Object.values(closed.runStatus ?? {}).find(s => s.path === firstCheckout)?.rows[0]?.run?.closed, true);
  await f.refresh();
  assert.deepEqual(f.notifications(), [needs, needs, needs, needs,
    { title: 'Loop finished: example/demo', body: '1 landed, 1 parked, 2 decisions' }]);
  assert.deepEqual(f.worker.refusals, []);
});

test('does not notify for disabled settings or retry a rejected desktop notification', async t => {
  const f = await fixture(t, true, { notifyLoopDone: false, notifyNeedsYou: false });
  await f.wait(m => m.needsYou?.length === 2 || m.configError !== null, 'initial statuses settle');
  assert.equal((await f.state()).configError, null);
  f.set('status-one', runStatus(firstCheckout, 'Review the map', { closed: true }));
  f.set('status-two', runStatus(secondCheckout, 'Review the chart'));
  await f.refresh();
  assert.deepEqual(f.notifications(), []);
  f.host.respond('notifications.show', () => { throw new Error('Example notification failure'); });
  f.set('config', { ...f.config, notifyLoopDone: true, notifyNeedsYou: true });
  f.set('status-two', runStatus(secondCheckout, 'Check the ledger'));
  t.mock.timers.tick(60_000);
  await awaitValue(() => f.worker.logs.includes('desktop notification failed') ? true : undefined,
    'worker handles host rejection');
  await f.wait(m => Object.values(m.runStatus ?? {}).every(s => !s.running), 'scheduled status polls settle');
  await f.refresh();
  assert.deepEqual(f.notifications(), [{ title: 'Loop needs you', body: 'Open Loop board for details.' }]);
});

test('raises and clears missed wake through the agent source with no run-status command', async t => {
  const f = await fixture(t);
  await f.ready();
  const deadline = now - 15 * 60_000;
  const alpha = checkoutAgents();
  const agent = alpha.result.worktrees[0]?.agents[0];
  assert.ok(agent);
  Object.assign(agent, { lastAssistantMessage: `${'x'.repeat(210)}\nWAITING: review the map until ${new Date(deadline).toISOString()}` });
  f.set('alpha', alpha);
  await f.worker.request('board.refresh', {});
  const stalled = await f.wait(m => m.stalls?.some(s => s.kind === 'missed-wake') === true, 'fresh agents-only poll detects missed wake');
  assert.equal(stalled.runStatus, undefined);
  assert.equal(stalled.stalls?.length, 1);
  assert.equal(stalled.agents.alpha?.rows[0]?.message, 'x'.repeat(200));
  assert.equal(stalled.status.tone, 'danger');
  assert.match(stalled.status.tooltip, /Missed wake: review the map/);
  agent.stateStartedAt = deadline;
  f.set('alpha', alpha);
  await f.worker.request('board.refresh', {});
  const resumed = await f.wait(m => m.agents.alpha?.rows[0]?.stateStartedAt === deadline, 'agent resumes at the deadline');
  assert.equal(resumed.stalls?.length ?? 0, 0);
  assert.equal(resumed.status.tone, 'neutral');
  assert.deepEqual(f.notifications(), []);
});

test('publishes amber then red for a waiting lane and ages the same pull row between polls', async t => {
  const f = await fixture(t);
  const first = await f.ready();
  assert.equal(first.status.text, '2 working · 1 blocked');
  assert.equal(first.status.tone, 'warning');
  assert.equal(first.pulls?.rows[0]?.greenForMinutes, 20);
  assert.equal(first.pulls?.rows[0]?.overdue, false);
  assert.equal(first.pullsTotal, 2);
  assert.ok(f.statusCalls().some(s => s.tone === 'warning' && s.text === first.status.text));
  f.set('alpha', agents('waiting'));
  for (let i = 1; i <= 3; i++) {
    t.mock.timers.tick(20_000);
    await f.wait(m => m.agents.alpha?.lastOkAt === now + i * 20_000, 'scheduled agent poll');
  }
  const aged = await f.state();
  assert.equal(aged.agents.alpha?.rows[0]?.needsInputSince, now);
  assert.equal(aged.status.tone, 'danger');
  assert.match(aged.status.tooltip, /Example lane blocked for 1m/);
  assert.equal(aged.pulls?.rows[0]?.greenForMinutes, 21);
  assert.equal(aged.pulls?.rows[0]?.overdue, true);
  assert.equal(f.calls('pulls').length, 1);
  const published = f.worker.posts.at(-1);
  assert.ok(published);
  assert.equal(published.event, 'board.changed');
  assert.equal((published.payload as BoardModel).pulls?.rows[0]?.greenForMinutes, 21);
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
  assert.equal(refreshing.agents.alpha?.running, true);
  await awaitValue(() => f.calls('alpha').length === 2 ? true : undefined, 'held agent process started');
  const updated = await f.wait(m => m.agents.beta?.lastOkAt === now + 10_000 && m.loops?.rows[0]?.id === 2
    && m.pulls?.rows[0]?.title === 'Second change' && m.costs?.lastOkAt === now + 10_000
    && m.rateLimits?.lastOkAt === now + 10_000, 'unrelated sources must finish while alpha is held');
  assert.equal(updated.agents.beta?.rows[0]?.subagents[0]?.state, 'unknown');
  assert.equal(updated.status.tone, 'warning');
  assert.equal(updated.agents.beta?.error, 'unknown state "future-state"');
  assert.match(updated.status.tooltip, /agents \(beta\): unknown state "future-state"/);
  assert.equal(await f.worker.command('board.refresh'), 'refreshing 5 sources');
  t.mock.timers.tick(10_000);
  f.release('alpha');
  const failure = await f.wait(m => m.agents.alpha?.status === 'failing', 'held agent poll should report parse failure');
  assert.equal(f.calls('alpha').length, 2);
  assert.deepEqual(failure.agents.alpha?.rows, first.agents.alpha?.rows);
  assert.equal(failure.agents.alpha?.lastOkAt, now);
  assert.equal(failure.agents.alpha?.failingSince, now + 20_000);
  assert.match(failure.agents.alpha?.error ?? '', /output not understood: \$\.result\.worktrees/);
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
  const updated = await f.wait(m => m.agents.alpha?.rows[0]?.workspace === workspace, 'long workspace should be published');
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
  await f.wait(m => !m.agents.alpha?.running && !m.agents.beta?.running, 'initial scheduled polls settle');
  t.mock.timers.tick(50_000);
  await f.wait(m => !m.agents.alpha?.running && !m.agents.beta?.running, 'scheduled agent polls settle');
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
