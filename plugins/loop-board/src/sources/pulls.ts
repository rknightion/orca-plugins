import type { PullRow } from '../protocol.ts';

export const QUERY = `query($q: String!) {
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
}`;

export function buildPullsArgv(config: { ghCli: string; owners: readonly string[] }): string[] {
  const search = 'is:pr is:open author:@me ' + config.owners.map(owner => `user:${owner}`).join(' ');
  return [config.ghCli, 'api', 'graphql', '-f', `query=${QUERY}`, '-f', `q=${search}`];
}

type Classification = Pick<PullRow, 'cls' | 'overdue' | 'greenForMinutes'>;
const minuteMs = 60_000;

// A parse row has its time-independent class. Keep only its green timestamp out of the model.
// The worker keeps the exact parse objects and spreads classification into fresh panel rows.
const greenAtByRow = new WeakMap<PullRow, number>();

export function classifyPull(row: PullRow, now: number, reviewWaitMinutes: number): Classification {
  const greenAt = greenAtByRow.get(row);
  if (greenAt === undefined) {
    return { cls: row.cls, overdue: false, greenForMinutes: null };
  }
  const ageMs = Math.max(0, now - greenAt);
  return {
    cls: row.cls,
    overdue: !row.isDraft && row.cls === 'awaiting-review' && ageMs > reviewWaitMinutes * minuteMs,
    greenForMinutes: Math.floor(ageMs / minuteMs),
  };
}

function pullClass(rollupState: string | null, reviewedOnHead: boolean): PullRow['cls'] {
  if (rollupState === 'FAILURE' || rollupState === 'ERROR') return 'failing';
  if (rollupState !== 'SUCCESS') return 'pending';
  return reviewedOnHead ? 'ready' : 'awaiting-review';
}

class InvalidPullOutput extends Error {}

function invalid(path: string, reason: string): never {
  throw new InvalidPullOutput(`${path}: ${reason}`);
}

function object(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid(path, 'expected an object');
  return value as Record<string, unknown>;
}

function array(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) invalid(path, 'expected an array');
  return value;
}

function nodes(value: unknown, path: string): unknown[] {
  return array(object(value, path).nodes, `${path}.nodes`);
}

function text(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.length === 0) invalid(path, 'expected a non-empty string');
  return value;
}

function integer(value: unknown, path: string, min: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) {
    invalid(path, `expected an integer of at least ${min}`);
  }
  return value;
}

function timestamp(value: unknown, path: string): number {
  const isoDateTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
  if (typeof value !== 'string' || !isoDateTime.test(value)) invalid(path, 'expected a timestamp with an offset');
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) invalid(path, 'expected a valid timestamp');
  return ms;
}

function parseRollup(value: unknown, path: string): { state: string | null; latest: number | null } {
  if (value === null) return { state: null, latest: null };
  const rollup = object(value, path);
  const state = text(rollup.state, `${path}.state`);
  let latest: number | null = null;
  for (const [i, value] of nodes(rollup.contexts, `${path}.contexts`).entries()) {
    const contextPath = `${path}.contexts.nodes[${i}]`;
    const context = object(value, contextPath);
    let ms: number;
    if (context.__typename === 'CheckRun') {
      if (context.completedAt === null) continue;
      ms = timestamp(context.completedAt, `${contextPath}.completedAt`);
    } else if (context.__typename === 'StatusContext') {
      ms = timestamp(context.createdAt, `${contextPath}.createdAt`);
    } else {
      invalid(`${contextPath}.__typename`, 'expected CheckRun or StatusContext');
    }
    latest = latest === null ? ms : Math.max(latest, ms);
  }
  return { state, latest };
}

function hasHeadReview(value: unknown, path: string, headOid: string): boolean {
  let reviewed = false;
  for (const [i, item] of nodes(value, path).entries()) {
    const reviewPath = `${path}.nodes[${i}]`;
    const review = object(item, reviewPath);
    const state = text(review.state, `${reviewPath}.state`);
    const submitted = review.submittedAt !== null;
    if (submitted) timestamp(review.submittedAt, `${reviewPath}.submittedAt`);
    const commitPath = `${reviewPath}.commit`;
    const oid = review.commit === null ? null : text(object(review.commit, commitPath).oid, `${commitPath}.oid`);
    if (state !== 'PENDING' && submitted && oid === headOid) reviewed = true;
  }
  return reviewed;
}

function parseRow(value: unknown, path: string): PullRow {
  const pull = object(value, path);
  const number = integer(pull.number, `${path}.number`, 1);
  const title = text(pull.title, `${path}.title`);
  const url = text(pull.url, `${path}.url`);
  const repo = text(object(pull.repository, `${path}.repository`).nameWithOwner, `${path}.repository.nameWithOwner`);
  const { isDraft } = pull;
  if (typeof isDraft !== 'boolean') invalid(`${path}.isDraft`, 'expected a boolean');
  const autoMerge = pull.autoMergeRequest !== null;
  if (autoMerge) {
    const autoMergePath = `${path}.autoMergeRequest`;
    timestamp(object(pull.autoMergeRequest, autoMergePath).enabledAt, `${autoMergePath}.enabledAt`);
  }

  const commits = nodes(pull.commits, `${path}.commits`);
  if (commits.length > 1) invalid(`${path}.commits.nodes`, 'expected only the head commit');
  const nodePath = `${path}.commits.nodes[0]`;
  const headPath = `${nodePath}.commit`;
  const head = object(object(commits[0], nodePath).commit, headPath);
  const headOid = text(head.oid, `${headPath}.oid`);
  const { state, latest } = parseRollup(head.statusCheckRollup, `${headPath}.statusCheckRollup`);
  const cls = pullClass(state, hasHeadReview(pull.reviews, `${path}.reviews`, headOid));

  const row: PullRow = { number, title, url, repo, isDraft, autoMerge, headOid, cls, overdue: false, greenForMinutes: null };
  if (state === 'SUCCESS' && latest !== null) greenAtByRow.set(row, latest);
  return row;
}

export function parsePulls(json: unknown): { rows: PullRow[]; total: number } | { error: string } {
  try {
    const response = object(json, '$');
    if (response.errors !== undefined && array(response.errors, '$.errors').length > 0) {
      invalid('$.errors', 'GraphQL query failed');
    }
    const path = '$.data.search';
    const search = object(object(response.data, '$.data').search, path);
    const total = integer(search.issueCount, `${path}.issueCount`, 0);
    const rows = nodes(search, path).map((node, i) => parseRow(node, `${path}.nodes[${i}]`));
    return { rows, total };
  } catch (error) {
    if (error instanceof InvalidPullOutput) return { error: error.message };
    throw error;
  }
}
