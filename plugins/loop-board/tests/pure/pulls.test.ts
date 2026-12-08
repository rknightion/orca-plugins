import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildPullsArgv, parsePulls, QUERY } from '../../src/sources/pulls.ts';

function fixture() {
  return JSON.parse(readFileSync(new URL('../../fixtures/pulls.good.json', import.meta.url), 'utf8'));
}

test('pulls use the fixed GraphQL query and pass search as one argument', () => {
  assert.equal(QUERY, `query($q: String!) {
  rateLimit { cost remaining }
  search(query: $q, type: ISSUE, first: 50) {
    issueCount
    nodes { ... on PullRequest {
      number title url isDraft repository { nameWithOwner } autoMergeRequest { enabledAt }
      commits(last: 1) { nodes { commit { oid statusCheckRollup { state contexts(first: 100) { nodes {
        __typename ... on CheckRun { name conclusion status completedAt } ... on StatusContext { context state createdAt } } } } } } }
      reviews(last: 30) { nodes { state submittedAt commit { oid } } }
    } }
  }
}`);
  assert.deepEqual(buildPullsArgv({ ghCli: 'gh', owners: ['example-org', 'example-user'] }), [
    'gh', 'api', 'graphql', '-f', `query=${QUERY}`, '-f', 'q=is:pr is:open author:@me user:example-org user:example-user',
  ]);
});

test('parsePulls preserves the total and only exposes panel fields', () => {
  const parsed = parsePulls(fixture());
  assert.ok('rows' in parsed);
  assert.equal(parsed.total, 52);
  assert.deepEqual(parsed.rows.map(row => row.number), [11, 12, 13, 14, 15, 16]);
  assert.deepEqual(parsed.rows[2], {
    number: 13, title: 'Document the colour scale', url: 'https://github.com/example-org/example-repo/pull/13',
    repo: 'example-org/example-repo', isDraft: false, autoMerge: true, headOid: 'head-13',
    cls: 'awaiting-review', overdue: false, greenForMinutes: null,
  });
  assert.equal(parsed.rows[4]?.isDraft, true);
  const third = parsed.rows[2];
  assert.ok(third);
  assert.deepEqual(Reflect.ownKeys(third).sort(), Object.keys(third).sort());
  assert.doesNotMatch(JSON.stringify(parsed), /statusCheckRollup|reviews|old-13|greenAt/);
});

test('parsePulls accepts an empty search', () => {
  assert.deepEqual(parsePulls({ data: { search: { issueCount: 0, nodes: [] } } }), { rows: [], total: 0 });
});

test('parsePulls rejects GraphQL partial results without echoing upstream text', () => {
  assert.deepEqual(parsePulls({ ...fixture(), errors: [{ message: 'not for display' }] }), {
    error: '$.errors: GraphQL query failed',
  });
});

test('parsePulls names the path of malformed search, head, contexts and review data', () => {
  const badCount = fixture();
  badCount.data.search.issueCount = '52';
  const badNodes = fixture();
  delete badNodes.data.search.nodes;
  const badHead = fixture();
  badHead.data.search.nodes[0].commits.nodes = [];
  const badContext = fixture();
  badContext.data.search.nodes[2].commits.nodes[0].commit.statusCheckRollup.contexts.nodes[0].createdAt = 'not a date';
  const badReview = fixture();
  delete badReview.data.search.nodes[2].reviews.nodes[0].commit.oid;
  for (const [input, path] of [
    [null, '$'],
    [badCount, '$.data.search.issueCount'],
    [badNodes, '$.data.search.nodes'],
    [badHead, '$.data.search.nodes[0].commits.nodes[0]'],
    [badContext, '$.data.search.nodes[2].commits.nodes[0].commit.statusCheckRollup.contexts.nodes[0].createdAt'],
    [badReview, '$.data.search.nodes[2].reviews.nodes[0].commit.oid'],
  ] as const) {
    const result = parsePulls(input);
    assert.ok('error' in result);
    assert.ok(result.error.startsWith(`${path}: `), result.error);
  }
});
