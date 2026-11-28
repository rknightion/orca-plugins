import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { run } from '../../src/runner.ts';

const shell = (script: string, ...args: string[]) => ['/bin/sh', '-c', script, 'board-test', ...args];

test('returns the real exit code, both streams and literal argv', async () => {
  const argument = 'one; printf two';
  const result = await run(shell('printf "%s" "$1"; printf warning >&2; exit 3', argument));
  assert.deepEqual({ ...result, durationMs: 0 }, {
    exitCode: 3, signal: null, stdout: argument, stderr: 'warning', durationMs: 0,
    timedOut: false, truncated: false, spawnError: null,
  });
  assert.ok(result.durationMs >= 0);
});

test('times out with SIGTERM', { timeout: 8_000 }, async () => {
  const result = await run(shell('exec sleep 30'), { timeoutMs: 50 });
  assert.equal(result.timedOut, true);
  assert.equal(result.exitCode, null);
  assert.equal(result.signal, 'SIGTERM');
  assert.equal(result.spawnError, null);
});

test('escalates to SIGKILL when a child ignores SIGTERM', { timeout: 9_000 }, async () => {
  const result = await run(shell("trap '' TERM; printf ready; exec sleep 30"), { timeoutMs: 500 });
  assert.equal(result.stdout, 'ready');
  assert.equal(result.timedOut, true);
  assert.equal(result.signal, 'SIGKILL');
  assert.ok(result.durationMs >= 5_000);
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

test('caps each stream in bytes without terminating the child', async () => {
  const result = await run(shell('printf "ééé"; printf 12345 >&2; exit 3'), { maxBytes: 4 });
  assert.equal(result.exitCode, 3);
  assert.equal(result.stdout, 'éé');
  assert.equal(result.stderr, '1234');
  assert.equal(result.truncated, true);
  const exact = await run(shell('printf 1234; printf 5678 >&2'), { maxBytes: 4 });
  assert.equal(exact.truncated, false);
});

test('reports asynchronous and synchronous spawn failures', async () => {
  const missing = await run(['/nonexistent/example-command-for-test']);
  assert.match(missing.spawnError ?? '', /ENOENT/);
  assert.equal(missing.exitCode, null);
  assert.notEqual((await run([])).spawnError, null);
});
