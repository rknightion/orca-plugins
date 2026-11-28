import { parseDateTime } from '../time.ts';

export type DefaultBranchRow = {
  repo: string;
  name: string;
  oid: string;
  state: 'SUCCESS' | 'FAILURE' | 'ERROR' | 'PENDING' | 'EXPECTED' | null;
  committedAt: number;
};

function sortedRepos(repos: readonly string[]): string[] | null {
  for (const repo of repos) {
    const match = /^[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?\/([A-Za-z0-9_.-]+)$/.exec(repo);
    if (!match || match[0] !== repo || match[1] === '.' || match[1] === '..') return null;
  }
  return [...new Set(repos)].sort();
}

const alias = (index: number) => `r${index}`;

export function buildDefaultBranchesArgv(ghCli: string, repos: readonly string[]): string[] | null {
  const ordered = sortedRepos(repos);
  // Refuse a malformed batch instead of silently dropping a running repository.
  if (!ordered?.length) return null;
  const variables: string[] = [];
  const selections: string[] = [];
  const fields: string[] = [];
  for (const [index, repo] of ordered.entries()) {
    const [owner, name] = repo.split('/');
    variables.push(`$owner${index}: String!`, `$name${index}: String!`);
    selections.push(`  ${alias(index)}: repository(owner: $owner${index}, name: $name${index}) {
    defaultBranchRef { name target { ... on Commit { oid statusCheckRollup { state } committedDate } } }
  }`);
    // Raw fields keep names such as 123 and false as JSON strings.
    fields.push('-f', `owner${index}=${owner}`, '-f', `name${index}=${name}`);
  }
  const query = `query(${variables.join(', ')}) {\n${selections.join('\n')}\n}`;
  return [ghCli, 'api', 'graphql', '-f', `query=${query}`, ...fields];
}

class InvalidDefaultBranchOutput extends Error {}

function invalid(path: string, reason: string): never {
  throw new InvalidDefaultBranchOutput(`${path}: ${reason}`);
}

function object(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid(path, 'expected an object');
  return value as Record<string, unknown>;
}

function text(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.length === 0) invalid(path, 'expected a non-empty string');
  return value;
}

function parseState(value: unknown, path: string): DefaultBranchRow['state'] {
  if (value === null) return null;
  const { state } = object(value, path);
  switch (state) {
    case 'SUCCESS': case 'FAILURE': case 'ERROR': case 'PENDING': case 'EXPECTED': return state;
    default: invalid(`${path}.state`, 'expected a status state');
  }
}

function parseRow(value: unknown, repo: string, path: string): DefaultBranchRow | null {
  if (value === null) return null;
  const { defaultBranchRef } = object(value, path);
  if (defaultBranchRef === null) return null;
  const refPath = `${path}.defaultBranchRef`;
  const ref = object(defaultBranchRef, refPath);
  const name = text(ref.name, `${refPath}.name`);
  const commitPath = `${refPath}.target`;
  const commit = object(ref.target, commitPath);
  const oid = text(commit.oid, `${commitPath}.oid`);
  const state = parseState(commit.statusCheckRollup, `${commitPath}.statusCheckRollup`);
  const datePath = `${commitPath}.committedDate`;
  const date = text(commit.committedDate, datePath);
  const committedAt = parseDateTime(date);
  if (committedAt === null) invalid(datePath, 'expected a valid date/time');
  return { repo, name, oid, state, committedAt };
}

export function parseDefaultBranches(raw: unknown, repos: readonly string[]): DefaultBranchRow[] | { error: string } {
  const ordered = sortedRepos(repos);
  if (!ordered) return { error: 'expected repository slugs in owner/name form' };
  try {
    const response = object(raw, '$');
    if (response.errors !== undefined) {
      if (!Array.isArray(response.errors)) invalid('$.errors', 'expected an array');
      if (response.errors.length > 0) invalid('$.errors', 'GraphQL query failed');
    }
    const data = object(response.data, '$.data');
    const rows: DefaultBranchRow[] = [];
    for (const [index, repo] of ordered.entries()) {
      const key = alias(index);
      const row = parseRow(data[key], repo, `$.data.${key}`);
      if (row !== null) rows.push(row);
    }
    return rows;
  } catch (error) {
    if (error instanceof InvalidDefaultBranchOutput) return { error: error.message };
    throw error;
  }
}

export function mainRedReasons(rows: readonly DefaultBranchRow[]): string[] {
  return rows.filter(row => row.state === 'FAILURE' || row.state === 'ERROR').map(row => `main red: ${row.repo}`);
}
