import { isDeepStrictEqual } from 'node:util';
import type { CheckConfig, Config } from './config.ts';
import type { CheckState, FailureCause, HistoryRow } from './protocol.ts';
import { createLimiter, run } from './runner.ts';
import type { RunResult } from './runner.ts';

type Rules = Pick<CheckConfig, 'okExitCodes' | 'driftExitCodes' | 'driftIfOutputContains'>;

function failureCause(result: RunResult): FailureCause | null {
  if (result.timedOut) return 'timeout';
  if (result.spawnError !== null) return 'spawn-failure';
  return result.signal !== null ? 'signal' : null;
}

export function classify(result: RunResult, check: Rules): 'ok' | 'drift' | 'error' {
  if (failureCause(result)) return 'error';
  if ((result.exitCode !== null && check.driftExitCodes.includes(result.exitCode)) ||
      (check.driftIfOutputContains !== undefined && result.stdout.includes(check.driftIfOutputContains))) return 'drift';
  return result.exitCode !== null && check.okExitCodes.includes(result.exitCode) ? 'ok' : 'error';
}

export function outputTail({ stdout, stderr }: Pick<RunResult, 'stdout' | 'stderr'>) {
  const separator = stdout && stderr && !stdout.endsWith('\n') ? '\n' : '';
  const output = (stdout + separator + stderr).replace(/\r\n/g, '\n').replace(/\n$/, '');
  // Walk back from the end instead of allocating an array of every output line.
  let start = output.length;
  for (let line = 0; line < 20 && start >= 0; line++) {
    start = start === 0 ? -1 : output.lastIndexOf('\n', start - 1);
  }
  const bytes = Buffer.from(output.slice(start + 1));
  let offset = Math.max(0, bytes.length - 4096);
  while (offset < bytes.length && ((bytes[offset] ?? 0) & 0xc0) === 0x80) offset++;
  return { outputTail: bytes.toString('utf8', offset), truncated: start >= 0 || offset > 0 };
}

type Entry = { definition: CheckConfig; state: CheckState; timer?: ReturnType<typeof setInterval> };

function newEntry(definition: CheckConfig): Entry {
  const { id, label } = definition;
  return { definition, state: { id, label, result: 'never-run', running: false, lastRunAt: null,
    durationMs: null, exitCode: null, cause: null, truncated: false, outputTail: '',
    ...(definition.group === undefined ? {} : { group: definition.group }),
    ...(definition.fix === undefined ? {} : { fix: definition.fix }) } };
}

export function createScheduler(changed: () => void, log: (line: string) => void,
  onComplete?: (id: string, row: HistoryRow) => void) {
  let entries = new Map<string, Entry>();
  const activeIds = new Set<string>();
  const queue = createLimiter(2);
  let firstPass: ReturnType<typeof setTimeout> | undefined;

  function launch(targets: Iterable<Entry>): number {
    let count = 0;
    for (const entry of targets) {
      if (entry.state.running) continue; // Includes jobs already queued for a slot.
      count++;
      entry.state = { ...entry.state, running: true };
      const check = entry.definition;
      const current = () => entries.get(check.id) === entry;
      void queue.schedule(async () => {
        if (!current()) return; // Removed or replaced while waiting.
        activeIds.add(check.id);
        try {
          const completed = await run(check.argv, { timeoutMs: check.timeoutSeconds * 1000 });
          const result = classify(completed, check);
          const { exitCode, durationMs } = completed;
          const logId = check.id.replaceAll('\r', '\\r').replaceAll('\n', '\\n');
          log(`check ${logId}: ${result} exit=${exitCode} ${durationMs}ms`);
          if (!current()) return; // Never post stale results into a replacement row.
          const at = Date.now();
          const tail = outputTail(completed);
          entry.state = { ...entry.state, result, exitCode, durationMs, lastRunAt: at,
            outputTail: tail.outputTail, cause: failureCause(completed), truncated: completed.truncated || tail.truncated,
            running: false };
          onComplete?.(check.id, { result, at });
          changed();
        } finally {
          activeIds.delete(check.id);
        }
      }, () => !current() || !activeIds.has(check.id));
    }
    return count;
  }

  function runNow(id?: string) {
    const match = id === undefined ? undefined : entries.get(id);
    const count = launch(id === undefined ? entries.values() : match ? [match] : []);
    if (count) changed();
    return count;
  }

  function arm(entry: Entry) {
    entry.timer = setInterval(() => {
      if (launch([entry])) changed();
    }, entry.definition.everyMinutes * 60_000);
  }

  return {
    states: () => Array.from(entries.values(), entry => entry.state),
    runNow,
    replace(config: Config, starting: boolean) {
      const next = new Map<string, Entry>();
      const fresh: Entry[] = [];
      for (const check of config.checks) {
        const old = entries.get(check.id);
        if (old && isDeepStrictEqual(old.definition, check)) next.set(check.id, old);
        else {
          const entry = newEntry(check);
          next.set(check.id, entry);
          fresh.push(entry);
        }
      }
      for (const [id, entry] of entries) {
        if (next.get(id) !== entry) clearInterval(entry.timer);
      }
      entries = next;
      queue.setLimit(config.concurrency);
      if (starting) {
        firstPass = setTimeout(() => {
          firstPass = undefined;
          for (const entry of entries.values()) arm(entry);
          runNow();
        }, 30_000);
      } else {
        for (const entry of fresh) arm(entry);
        launch(fresh);
      }
    },
    clear() {
      clearTimeout(firstPass);
      firstPass = undefined;
      for (const entry of entries.values()) clearInterval(entry.timer);
      entries.clear();
    },
  };
}
