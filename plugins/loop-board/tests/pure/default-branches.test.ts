import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildDefaultBranchesArgv, mainRedReasons, parseDefaultBranches } from '../../src/sources/default-branches.ts';

const committedDate = '2026-01-02T03:04:05Z';
const oid = '0123456789abcdef0123456789abcdef01234567';

function repository(state: string | null, name = 'trunk') {
  return {
    defaultBranchRef: {
      name,
      target: { oid, committedDate, statusCheckRollup: state === null ? null : { state } },
    },
  };
}

test('zero repositories need no request; one uses the Commit fragment and raw string fields', () => {
  assert.equal(buildDefaultBranchesArgv('gh', []), null);
  assert.deepEqual(parseDefaultBranches({ data: {} }, []), []);

  const argv = buildDefaultBranchesArgv('gh', ['123/false']);
  assert.ok(argv);
  const query = argv[4];
  assert.ok(query !== undefined);
  assert.match(query, /^query=query\s*\(\$owner0:\s*String!,\s*\$name0:\s*String!\)/);
  assert.match(query, /r0:\s*repository\(owner:\s*\$owner0,\s*name:\s*\$name0\)/);
  assert.match(query, /defaultBranchRef\s*\{\s*name\s*target\s*\{\s*\.\.\. on Commit\s*\{/);
  assert.match(query, /\boid\b/);
  assert.match(query, /\bcommittedDate\b/);
  assert.match(query, /statusCheckRollup\s*\{\s*state\s*\}/);
  assert.doesNotMatch(query, /123|false/);
  assert.deepEqual(argv, ['gh', 'api', 'graphql', '-f', query, '-f', 'owner0=123', '-f', 'name0=false']);
});

test('one sorted and deduplicated batch maps response aliases back to their repositories', () => {
  const repos = ['sample-team/zeta', 'demo-team/alpha', 'sample-team/zeta'];
  const argv = buildDefaultBranchesArgv('gh', repos);
  assert.ok(argv);
  assert.deepEqual(argv, buildDefaultBranchesArgv('gh', ['demo-team/alpha', 'sample-team/zeta']));
  assert.deepEqual(argv.slice(5), [
    '-f', 'owner0=demo-team', '-f', 'name0=alpha', '-f', 'owner1=sample-team', '-f', 'name1=zeta',
  ]);
  const query = argv[4];
  assert.ok(query !== undefined);
  assert.deepEqual([...query.matchAll(/r(\d+):\s*repository\(owner:\s*\$owner\1,\s*name:\s*\$name\1\)/g)]
    .map(match => match[1]), ['0', '1']);
  assert.deepEqual(parseDefaultBranches({ data: { r1: repository('FAILURE'), r0: repository('SUCCESS', 'main') } }, repos), [
    { repo: 'demo-team/alpha', name: 'main', oid, state: 'SUCCESS', committedAt: Date.parse(committedDate) },
    { repo: 'sample-team/zeta', name: 'trunk', oid, state: 'FAILURE', committedAt: Date.parse(committedDate) },
  ]);
});

test('malformed slugs make a batch unusable and are never sent or echoed', () => {
  for (const slug of ['demo-team', '/alpha', 'demo-team/alpha/beta', 'demo team/alpha', 'demo-team/@file',
    'demo-team/..', 'demo-team/alpha\n', 'demo-team/repo") { viewer { login } } #']) {
    const repos = ['sample-team/zeta', slug];
    assert.equal(buildDefaultBranchesArgv('gh', repos), null);
    assert.deepEqual(parseDefaultBranches({ data: {} }, repos), { error: 'expected repository slugs in owner/name form' });
  }
});

test('only FAILURE and ERROR produce reasons; legal nulls do not', () => {
  const repos = ['demo-team/error', 'demo-team/expected', 'demo-team/failure', 'demo-team/no-branch',
    'demo-team/no-checks', 'demo-team/no-repo', 'demo-team/pending', 'demo-team/success'];
  const parsed = parseDefaultBranches({ data: {
    r0: repository('ERROR'), r1: repository('EXPECTED'), r2: repository('FAILURE'), r3: { defaultBranchRef: null },
    r4: repository(null), r5: null, r6: repository('PENDING'), r7: repository('SUCCESS'),
  } }, repos);
  assert.ok(Array.isArray(parsed));
  assert.deepEqual(parsed.map(({ repo, state }) => [repo, state]), [
    [repos[0], 'ERROR'], [repos[1], 'EXPECTED'], [repos[2], 'FAILURE'], [repos[4], null],
    [repos[6], 'PENDING'], [repos[7], 'SUCCESS'],
  ]);
  assert.deepEqual(mainRedReasons(parsed), ['main red: demo-team/error', 'main red: demo-team/failure']);
});

test('API errors and malformed or incomplete data fail the whole batch without exposing upstream text', () => {
  const repos = ['demo-team/alpha', 'demo-team/beta'];
  const complete = { data: { r0: repository('SUCCESS'), r1: null } };
  const partial = { ...complete, errors: [{ message: 'not for display' }] };
  const branch = repository('SUCCESS').defaultBranchRef;
  for (const [input, path] of [
    [null, '$'],
    [{ message: 'not for display' }, '$.data'],
    [partial, '$.errors'],
    [{ ...complete, errors: 'not for display' }, '$.errors'],
    [{ data: { r0: repository('SUCCESS') } }, '$.data.r1'],
    [{ data: { ...complete.data, r1: {} } }, '$.data.r1.defaultBranchRef'],
    [{ data: { ...complete.data, r1: { defaultBranchRef: { name: 'main', target: {} } } } }, '$.data.r1.defaultBranchRef.target.oid'],
    [{ data: { ...complete.data, r1: { defaultBranchRef: { ...branch, target: { oid, committedDate } } } } },
      '$.data.r1.defaultBranchRef.target.statusCheckRollup'],
    [{ data: { ...complete.data, r1: repository('not for display') } }, '$.data.r1.defaultBranchRef.target.statusCheckRollup.state'],
    [{ data: { ...complete.data, r1: { defaultBranchRef: { ...branch, target: { ...branch.target, committedDate: '2026-02-30T00:00:00Z' } } } } },
      '$.data.r1.defaultBranchRef.target.committedDate'],
  ] as const) {
    const result = parseDefaultBranches(input, repos);
    assert.ok('error' in result);
    assert.ok(result.error.startsWith(`${path}: `), result.error);
    assert.doesNotMatch(result.error, /not for display/);
  }
  assert.deepEqual(parseDefaultBranches({ ...complete, errors: [] }, repos), parseDefaultBranches(complete, repos));
});
