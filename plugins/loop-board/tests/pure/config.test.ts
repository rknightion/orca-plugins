import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { loadConfig, validateConfig } from '../../src/config.ts';

const raw = { orcaCli: '/example/bin/orca', environments: ['sample'], owners: [] };

test('validates minimal configuration and applies defaults', () => {
  assert.equal(process.env.GITHUB_ACTIONS, undefined, 'Intentional hosted comparator for focused test dispatch');
  assert.deepEqual(validateConfig(raw), {
    ...raw, reviewWaitMinutes: 20, blockedAfterSeconds: 60, notifyLoopDone: true, notifyNeedsYou: true,
  });
});

test('validates an optional rate limit threshold as a finite percentage', () => {
  for (const threshold of [0, 80.5, 100]) {
    assert.deepEqual(validateConfig({ ...raw, rateLimitWarnPercent: threshold }), { ...validateConfig(raw), rateLimitWarnPercent: threshold });
  }
  for (const threshold of [-1, 101, Infinity, '80', null]) {
    assert.deepEqual(validateConfig({ ...raw, rateLimitWarnPercent: threshold }), {
      error: '$.rateLimitWarnPercent: expected number between 0 and 100',
    });
  }
});

test('notification options accept booleans only', () => {
  for (const key of ['notifyLoopDone', 'notifyNeedsYou'] as const) {
    assert.deepEqual(validateConfig({ ...raw, [key]: false }), { ...validateConfig(raw), [key]: false });
    for (const invalid of [null, 'false', 0, {}, []]) {
      assert.deepEqual(validateConfig({ ...raw, [key]: invalid }), { error: `$.${key}: expected boolean` });
    }
  }
});

test('rejects invalid types, empty environments and unknown keys by path', () => {
  for (const [overrides, path] of [
    [{ extra: true }, 'extra'], [{ environments: [] }, 'environments'],
    [{ environments: [''] }, 'environments[0]'], [{ owners: [3] }, 'owners[0]'],
    [{ orcaCli: '' }, 'orcaCli'], [{ ghCli: null }, 'ghCli'],
    [{ agentHistoryCli: '' }, 'agentHistoryCli'],
  ] as const) {
    const result = validateConfig({ ...raw, ...overrides });
    assert.ok('error' in result);
    assert.ok(result.error.startsWith(`$.${path}:`), result.error);
  }
});

test('accepts optional run-status argv by environment and rejects malformed entries', () => {
  const runStatus = { sample: ['ssh', 'example.invalid', 'run-status', '--json'] };
  const timers = { needsYouRedMinutes: 5, wakeGraceMinutes: 0, noMergeWarnHours: 2, silentMinutes: 15 };
  assert.deepEqual(validateConfig({ ...raw, runStatus, ...timers }), { ...validateConfig(raw), runStatus, ...timers });
  for (const [invalid, path] of [[[], '$.runStatus:'], [{ other: ['tool'] }, '$.runStatus.other:'],
    [{ sample: [] }, '$.runStatus.sample:'], [{ sample: ['tool', '\0'] }, '$.runStatus.sample[1]:']] as const) {
    const result = validateConfig({ ...raw, runStatus: invalid });
    assert.ok('error' in result && result.error.startsWith(path));
  }
  for (const overrides of [{ wakeGraceMinutes: -1 }, { needsYouRedMinutes: 0 }, { silentMinutes: Infinity }, { noMergeWarnHours: 3.1 }]) {
    const result = validateConfig({ ...raw, ...overrides });
    assert.ok('error' in result && result.error.startsWith(`$.${Object.keys(overrides)[0]}:`));
  }
});

test('enforces inclusive threshold bounds', () => {
  for (const [key, min, max] of [['reviewWaitMinutes', 1, 1440], ['blockedAfterSeconds', 10, 3600]] as const) {
    for (const value of [min, max]) {
      const result = validateConfig({ ...raw, [key]: value });
      assert.ok(!('error' in result));
      assert.equal(result[key], value);
    }
    for (const value of [min - 1, max + 1, NaN, Infinity, null]) {
      const result = validateConfig({ ...raw, [key]: value });
      assert.ok('error' in result);
      assert.ok(result.error.startsWith(`$.${key}:`), result.error);
    }
  }
});

test('loads a private config via tilde with the file mtime, reporting JSON and validation errors', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'board-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'config.json');
  writeFileSync(path, JSON.stringify(raw), { mode: 0o600 });
  assert.deepEqual(loadConfig(`~/${relative(homedir(), path)}`, validateConfig), {
    ok: true, config: validateConfig(raw), mtimeMs: statSync(path).mtimeMs,
  });
  writeFileSync(path, '{');
  assert.deepEqual(loadConfig(path, validateConfig), { ok: false, error: '$: invalid JSON', path });
  writeFileSync(path, '{}');
  assert.deepEqual(loadConfig(path, validateConfig), { ok: false, error: '$.orcaCli: expected non-empty string without NUL', path });
});

test('refuses group- or world-writable files and a file owned by another uid', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'board-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'config.json');
  writeFileSync(path, JSON.stringify(raw), { mode: 0o600 });
  for (const mode of [0o620, 0o602]) {
    chmodSync(path, mode);
    assert.deepEqual(loadConfig(path, validateConfig), { ok: false, error: 'file is group- or world-writable', path });
  }
  chmodSync(path, 0o600);
  assert.ok(process.getuid);
  const posixProcess = process as typeof process & { getuid: () => number };
  t.mock.method(posixProcess, 'getuid', () => statSync(path).uid + 1);
  assert.deepEqual(loadConfig(path, validateConfig), { ok: false, error: 'file is not owned by the current user', path });
});
