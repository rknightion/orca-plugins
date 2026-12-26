import assert from 'node:assert/strict';
import { test } from 'node:test';
import { failureFingerprint } from '../../src/acknowledgements.ts';

const failure = { result: 'drift', exitCode: 1, cause: null, outputTail: '2020-01-01 count 2' } as const;

test('hashes the failure with each run of digits normalised', () => {
  const fingerprint = failureFingerprint(failure);
  assert.equal(fingerprint, 'd84c543695a9755f18bc2bc6415a0c1fe4f0f8ffc06c53a00bd8d90c0adab138');
  assert.equal(fingerprint, failureFingerprint({ ...failure, outputTail: '2020-12-31 count 1000' }));
  for (const changed of [
    { ...failure, result: 'error' } as const,
    { ...failure, exitCode: 2 },
    { ...failure, exitCode: null },
    { ...failure, outputTail: '2020-01-01 missing 2' },
    { ...failure, outputTail: '2020-01-01 count #' },
  ]) assert.notEqual(fingerprint, failureFingerprint(changed));
  assert.equal(failureFingerprint({ ...failure, result: 'ok' }), undefined);
  assert.equal(failureFingerprint({ ...failure, result: 'never-run' }), undefined);
});
