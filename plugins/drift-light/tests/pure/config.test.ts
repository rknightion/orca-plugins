import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkFile, loadConfig, validateConfig } from '../../src/config.ts';

const sample = { orcaCli: 'orca', checks: [{ id: 'sample', label: 'Sample', argv: ['example'] }] };

test('applies defaults and preserves literal argv', () => {
  assert.deepEqual(validateConfig(sample), {
    orcaCli: 'orca', concurrency: 2,
    checks: [{ id: 'sample', label: 'Sample', argv: ['example'], everyMinutes: 60,
      timeoutSeconds: 300, okExitCodes: [0], driftExitCodes: [1] }],
  });
});

test('rejects unknown keys, duplicate ids, empty argv and malformed fields with their paths', () => {
  const check = sample.checks[0];
  for (const [raw, path] of [
    [{ ...sample, extra: true }, '$.extra'],
    [{ ...sample, checks: [{ ...check, extra: true }] }, '$.checks[0].extra'],
    [{ ...sample, checks: [check, check] }, '$.checks[1].id'],
    [{ ...sample, checks: [{ ...check, argv: [] }] }, '$.checks[0].argv'],
    [{ ...sample, checks: [{ ...check, argv: [''] }] }, '$.checks[0].argv[0]'],
    [{ ...sample, checks: [{ ...check, driftExitCodes: ['1'] }] }, '$.checks[0].driftExitCodes[0]'],
    [{ ...sample, checks: [{ ...check, driftIfOutputContains: 1 }] }, '$.checks[0].driftIfOutputContains'],
  ] as const) {
    const result = validateConfig(raw);
    assert.ok('error' in result);
    assert.ok(result.error.startsWith(`${path}:`), result.error);
  }
});

test('rejects an empty stdout substring but preserves literal whitespace', () => {
  const withSubstring = (driftIfOutputContains: string) =>
    validateConfig({ ...sample, checks: [{ ...sample.checks[0], driftIfOutputContains }] });
  assert.deepEqual(withSubstring(''), {
    error: '$.checks[0].driftIfOutputContains: expected a non-empty string',
  }, 'empty stdout substring must be rejected');
  const valid = withSubstring(' \n');
  assert.ok(!('error' in valid));
  assert.equal(valid.checks[0]?.driftIfOutputContains, ' \n');
});

for (const [field, lower, upper] of [['concurrency', 1, 4], ['everyMinutes', 5, 1440], ['timeoutSeconds', 5, 3600]] as const) {
  test(`${field} accepts both bounds and refuses values outside`, () => {
    const config = (value: number) => field === 'concurrency' ? { ...sample, [field]: value } :
      { ...sample, checks: [{ ...sample.checks[0], [field]: value }] };
    for (const value of [lower - 1, upper + 1]) assert.ok('error' in validateConfig(config(value)));
    for (const value of [lower, upper]) assert.ok(!('error' in validateConfig(config(value))));
  });
}

test('refuses mismatched owners and group/world write modes', () => {
  assert.match(checkFile({ uid: 21, mode: 0o600 }, 20) ?? '', /owner/);
  for (const mode of [0o620, 0o602]) {
    assert.match(checkFile({ uid: 20, mode }, 20) ?? '', /writable/);
  }
  assert.equal(checkFile({ uid: 20, mode: 0o644 }, 20), null);
});

test('loads a tilde path and rejects unsafe permissions and invalid JSON', t => {
  const dir = mkdtempSync('/tmp/drift-config-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const old = process.env.HOME;
  t.after(() => { if (old === undefined) delete process.env.HOME; else process.env.HOME = old; });
  process.env.HOME = dir;
  const file = join(dir, 'checks.json');
  writeFileSync(file, JSON.stringify(sample), { mode: 0o600 });
  const loaded = loadConfig('~/checks.json', validateConfig);
  assert.ok(loaded.ok);
  assert.ok(Number.isFinite(loaded.mtimeMs));
  assert.equal(loaded.config.orcaCli, 'orca');
  chmodSync(file, 0o622);
  const refused = loadConfig('~/checks.json', validateConfig);
  assert.ok(!refused.ok);
  assert.equal(refused.path, file);
  assert.match(refused.error, /writable/);
  chmodSync(file, 0o600);
  writeFileSync(file, '{');
  const malformed = loadConfig('~/checks.json', validateConfig);
  assert.ok(!malformed.ok);
  assert.match(malformed.error, /^\$: invalid JSON/);
});
