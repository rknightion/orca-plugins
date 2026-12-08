import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { mockHost, mountWorker } from 'orca/testing';
import type { BoardModel } from '../../src/protocol.ts';
import * as workerModule from '../../src/worker.ts';

test('worker polls costs, switches only on request, and retains a closeout until dismissal', { timeout: 8_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'board-cards-'));
  const cli = join(dir, 'sample-cli');
  const configPath = join(dir, 'config.json');
  const checkout = '/example/atlas';
  const id = 'run-20300101-1';
  const key = 'example|tree-a|pane-a';
  const set = (name: string, value: unknown) => writeFileSync(join(dir, `${name}.json`), JSON.stringify(value), { mode: 0o600 });
  writeFileSync(cli, `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const name = args[0] === 'worktree' ? 'agents' : args[0] === 'run-status' ? 'status' : args[0] === 'terminal' ? 'focus' : args[2];
const root = path.dirname(process.argv[1]);
if (name === 'focus') fs.appendFileSync(path.join(root, 'switches'), JSON.stringify(args) + '\\n');
process.stdout.write(fs.readFileSync(path.join(root, name + '.json')));
`, { mode: 0o700 });
  set('config', { orcaCli: cli, agentHistoryCli: cli, environments: ['example'], owners: [], runStatus: { example: [cli, 'run-status', '--json'] } });
  set('agents', { result: { worktrees: [{ worktreeId: 'tree-a', path: checkout, displayName: 'Atlas', repo: 'example/atlas',
    agents: [{ paneKey: 'pane-a', address: 'term_sample', conversationName: `pi loop ${id}`, state: 'working' }] }] } });
  const open = { version: 1, checkout, repo: 'example/atlas', run: {
    id, dir: `${checkout}/codex/${id}`, protocol: 'v5', startedAt: new Date().toISOString(), unattended: false,
    closed: false, needsYou: [], needsYouAt: null, parked: [], closeout: null, lastMergedAt: null,
  } };
  set('status', open);
  set('ps', [{ cwd: '/example/unmatched', priced_cost_usd: 99 }, { cwd: checkout, priced_cost_usd: 1.25 }]);
  set('sql', []);
  set('loops', []);
  set('focus', { ok: true, result: { focus: { navigated: true } } });
  const host = mockHost({ capabilities: ['settings:own', 'notifications:show'], settings: { configPath } });
  const mounted = await mountWorker(workerModule, { host, commands: ['board.show', 'board.refresh'] });
  const switches = join(dir, 'switches');
  async function until(predicate: (model: BoardModel) => boolean) {
    const deadline = performance.now() + 3000;
    do {
      const model = await mounted.request('board.state', {}) as BoardModel;
      if (predicate(model)) return model;
      await setImmediate();
    } while (performance.now() < deadline);
    assert.fail('board worker did not publish the requested state');
  }
  const idle = (model: BoardModel) => [...Object.values(model.agents), ...Object.values(model.runStatus ?? {}),
    model.loops, model.costs, model.pulls].every(source => !source?.running);
  try {
    const opened = await until(model => idle(model) && model.runningCards?.[0]?.pricedCostUsd === 1.25);
    assert.equal(opened.runningCards?.[0]?.agent.key, key);
    assert.ok(opened.costs);
    assert.equal(Object.hasOwn(opened.costs, 'rows'), false);
    assert.equal(existsSync(switches), false);
    assert.deepEqual(await mounted.request('board.focus', { key: 'missing' }), { ok: false, error: 'unknown agent' });
    assert.equal(existsSync(switches), false);
    assert.deepEqual(await mounted.request('board.focus', { key }), { ok: true });
    assert.deepEqual(JSON.parse(readFileSync(switches, 'utf8')), [
      'terminal', 'switch', '--terminal', 'term_sample', '--environment', 'example', '--json',
    ]);
    set('focus', { ok: true, result: { focus: { navigated: false } } });
    assert.deepEqual(await mounted.request('board.focus', { key }), { ok: false, error: 'terminal navigation was skipped or superseded' });

    set('status', { ...open, run: { ...open.run, closed: true, closeout: { landed: [], parked: [], decisions: ['Choose a route'] } } });
    await mounted.request('board.refresh', {});
    const closed = await until(model => idle(model) && model.closeoutCards?.length === 1);
    assert.deepEqual(closed.runningCards, []);
    assert.equal(closed.status.tone, 'warning');
    assert.match(closed.status.tooltip, /closeout decisions/);
    set('agents', { result: { worktrees: [] } });
    await mounted.request('board.refresh', {});
    const kept = await until(model => idle(model) && model.agents.example?.rows.length === 0);
    assert.equal(kept.closeoutCards?.length, 1);
    const closeoutCard = closed.closeoutCards?.[0];
    assert.ok(closeoutCard);
    const dismissed = await mounted.request('board.dismiss', { key: closeoutCard.key }) as BoardModel;
    assert.deepEqual(dismissed.closeoutCards, []);
    assert.equal(dismissed.status.tone, 'neutral');
    assert.deepEqual(mounted.refusals, []);
  } finally {
    await mounted.deactivate();
    rmSync(dir, { recursive: true, force: true });
  }
});
