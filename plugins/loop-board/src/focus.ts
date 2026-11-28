import type { AgentRow } from './protocol.ts';
import type { RunResult } from './runner.ts';
import { isTerminalAddress } from './sources/agents.ts';

export type FocusResult = { ok: true } | { ok: false; error: string };

export function buildFocusArgv(orcaCli: string, row: AgentRow | undefined): string[] | { error: string } {
  if (row === undefined) return { error: 'unknown agent' };
  if (!isTerminalAddress(row.address)) return { error: 'agent has no terminal address' };
  return [orcaCli, 'terminal', 'switch', '--terminal', row.address, '--environment', row.environment, '--json'];
}

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

export function parseFocusResult(result: RunResult): FocusResult {
  const fail = (error: string): FocusResult => ({ ok: false, error });
  // These reasons go to the panel. Do not forward command output or a spawn error's text.
  if (result.timedOut) return fail('command timed out');
  if (result.spawnError !== null) return fail('cannot start command');
  if (result.signal !== null) return fail('command terminated by a signal');
  if (result.exitCode !== 0) return fail(`command exited ${result.exitCode ?? 'without a status'}`);
  if (result.truncated) return fail('command output exceeded the limit');

  const invalidReply = 'invalid terminal switch reply';
  let raw: unknown;
  try { raw = JSON.parse(result.stdout); }
  catch { return fail(invalidReply); }
  const reply = object(raw);
  if (reply?.ok === false) return fail('Orca rejected the terminal switch');
  if (reply?.ok !== true) return fail(invalidReply);
  const navigated = object(object(reply.result)?.focus)?.navigated;
  if (navigated === false) return fail('terminal navigation was skipped or superseded');
  return navigated === true ? { ok: true } : fail(invalidReply);
}
