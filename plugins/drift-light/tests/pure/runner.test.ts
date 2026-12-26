import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createLimiter, limiter, run } from '../../src/runner.ts';

test('runs argv without shell expansion and reports exit code 3', async () => {
  const result = await run(['/bin/sh', '-c', 'printf "%s" "$1"; printf warning >&2; exit 3', 'check', 'a; b']);
  assert.equal(result.exitCode, 3);
  assert.equal(result.stdout, 'a; b');
  assert.equal(result.stderr, 'warning');
  assert.equal(result.signal, null);
  assert.equal(result.spawnError, null);
  assert.equal(result.timedOut, false);
  assert.ok(result.durationMs >= 0);
});

test('times out and sends TERM to the child', async () => {
  const result = await run(['/bin/sh', '-c', 'while :; do :; done'], { timeoutMs: 50 });
  assert.equal(result.timedOut, true);
  assert.equal(result.signal, 'SIGTERM');
  assert.equal(result.exitCode, null);
});

test('a timeout reaches a descendant without inherited pipes', { timeout: 12_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'runner-test-'));
  const pidFile = join(directory, 'pid');
  const marker = join(directory, 'terminated');
  const descendant = `
    const fs = require('node:fs');
    process.on('SIGTERM', () => {
      fs.writeFileSync(process.argv[2], 'terminated');
      process.exit(0);
    });
    fs.writeFileSync(process.argv[1], String(process.pid));
    setInterval(() => {}, 1000);
  `;
  const wrapper = `
    const { spawn } = require('node:child_process');
    spawn(process.execPath, ['-e', process.argv[1], process.argv[2], process.argv[3]], { stdio: 'ignore' });
  `;
  try {
    const result = await run([process.execPath, '-e', wrapper, descendant, pidFile, marker], { timeoutMs: 1500 });
    assert.equal(result.timedOut, true);
    assert.ok(existsSync(pidFile), 'the descendant did not start');
    assert.equal(existsSync(marker), true, 'the descendant never received SIGTERM');
  } finally {
    if (existsSync(pidFile) && !existsSync(marker)) {
      try { process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL'); } catch {}
    }
    rmSync(directory, { recursive: true, force: true });
  }
});

test('caps each stream in bytes without killing the command', async () => {
  const result = await run(['/bin/sh', '-c', 'printf "ééé"; printf 123456 >&2; exit 3'], { maxBytes: 3 });
  assert.equal(result.truncated, true);
  assert.equal(result.exitCode, 3);
  assert.equal(result.stdout, 'é');
  assert.equal(result.stderr, '123');
});

test('reports a spawn error', async () => {
  const result = await run(['/nonexistent/drift-light-test']);
  assert.match(result.spawnError ?? '', /ENOENT/);
  assert.equal(result.exitCode, null);
});

test('limiter is FIFO and frees the slot after a rejection', async () => {
  const start = limiter(2);
  const seen: number[] = [];
  let releaseFirst!: () => void;
  let releaseSecond!: () => void;
  const first = new Promise<void>(resolve => { releaseFirst = resolve; });
  const second = new Promise<void>(resolve => { releaseSecond = resolve; });
  const one = start(async () => { seen.push(1); await first; });
  const two = start(async () => { seen.push(2); await second; });
  const three = start(async () => { seen.push(3); throw new Error('check failed'); });
  const four = start(async () => { seen.push(4); return 'done'; });
  const rejected = assert.rejects(three, /check failed/);
  await Promise.resolve();
  assert.deepEqual(seen, [1, 2]);
  releaseSecond();
  await two;
  await rejected;
  assert.equal(await four, 'done');
  assert.deepEqual(seen, [1, 2, 3, 4]);
  releaseFirst();
  await one;
});

test('a free slot starts the first ready job behind a blocked head', async () => {
  const queue = createLimiter(2);
  const seen: string[] = [];
  let activeId = false;
  let releaseSame!: () => void;
  let releaseOther!: () => void;
  let releaseReady!: () => void;
  const sameHeld = new Promise<void>(resolve => { releaseSame = resolve; });
  const otherHeld = new Promise<void>(resolve => { releaseOther = resolve; });
  const readyHeld = new Promise<void>(resolve => { releaseReady = resolve; });
  const same = queue.schedule(async () => {
    activeId = true;
    seen.push('old check');
    await sameHeld;
    activeId = false;
  });
  const other = queue.schedule(async () => { seen.push('other check'); await otherHeld; });
  const replacement = queue.schedule(async () => { seen.push('replacement'); }, () => !activeId);
  const ready = queue.schedule(async () => { seen.push('first ready'); await readyHeld; });
  const last = queue.schedule(async () => { seen.push('second ready'); });
  try {
    assert.deepEqual(seen, ['old check', 'other check']);
    releaseOther();
    await setImmediate();
    assert.deepEqual(seen, ['old check', 'other check', 'first ready'], 'A ready job should take the free slot');
    releaseReady();
    await setImmediate();
    assert.deepEqual(seen, ['old check', 'other check', 'first ready', 'second ready']);
  } finally {
    releaseOther();
    releaseReady();
    releaseSame();
    await Promise.all([same, other, replacement, ready, last]);
  }
  assert.deepEqual(seen, ['old check', 'other check', 'first ready', 'second ready', 'replacement']);
});
