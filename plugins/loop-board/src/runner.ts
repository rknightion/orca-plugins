import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
// Command deadlines follow real elapsed time, not the worker's poll clock.
import { clearTimeout, setTimeout } from 'node:timers';

export type RunResult = {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  truncated: boolean;
  spawnError: string | null;
};

function spawnCommand(argv: string[], grouped: boolean) {
  const [command, ...args] = argv;
  if (command === undefined) throw new TypeError('The "file" argument must be of type string. Received undefined');
  return spawn(command, args, { shell: false, detached: grouped, stdio: ['ignore', 'pipe', 'pipe'] });
}

export function run(
  argv: string[], { timeoutMs = 30_000, maxBytes = 1024 * 1024 }: { timeoutMs?: number; maxBytes?: number } = {},
): Promise<RunResult> {
  const started = performance.now();
  const result: RunResult = {
    exitCode: null, signal: null, stdout: '', stderr: '', durationMs: 0,
    timedOut: false, truncated: false, spawnError: null,
  };
  const finish = () => ({ ...result, durationMs: performance.now() - started });

  const grouped = process.platform !== 'win32';
  let child: ReturnType<typeof spawnCommand>;
  try {
    child = spawnCommand(argv, grouped);
  } catch (error) {
    result.spawnError = error instanceof Error ? error.message : String(error);
    return Promise.resolve(finish());
  }

  return new Promise((resolve) => {
    const capture = (stream: NodeJS.ReadableStream) => {
      const chunks: Buffer[] = [];
      let size = 0;
      stream.on('data', (chunk: Buffer) => {
        const take = Math.min(chunk.length, Math.max(0, maxBytes - size));
        if (take > 0) {
          chunks.push(take === chunk.length ? chunk : Buffer.from(chunk.subarray(0, take)));
          size += take;
        }
        if (take < chunk.length) result.truncated = true;
      });
      return () => Buffer.concat(chunks).toString('utf8');
    };
    const stdout = capture(child.stdout);
    const stderr = capture(child.stderr);
    let escalation: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    const signalGroup = (signal: NodeJS.Signals | 0): boolean => {
      if (!grouped) return signal !== 0 && child.kill(signal);
      if (child.pid === undefined) return false;
      try {
        return process.kill(-child.pid, signal);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ESRCH') return false;
        if (signal !== 0) result.spawnError ??= `could not signal command process group: ${code ?? 'unknown error'}`;
        return true;
      }
    };
    const complete = () => {
      clearTimeout(timeout);
      clearTimeout(escalation);
      result.stdout = stdout();
      result.stderr = stderr();
      resolve(finish());
    };
    const timeout = setTimeout(() => {
      result.timedOut = true;
      signalGroup('SIGTERM');
      escalation = setTimeout(() => {
        escalation = undefined;
        signalGroup('SIGKILL');
        // A subprocess that left the process group may still hold these pipes.
        child.stdout.destroy();
        child.stderr.destroy();
        if (closed) complete();
      }, 5_000);
    }, timeoutMs);

    child.on('error', (error) => { result.spawnError = error.message; });
    child.once('close', (exitCode, signal) => {
      closed = true;
      // Node can report a negative libuv code on spawn failure, not a process exit code.
      result.exitCode = exitCode !== null && exitCode >= 0 ? exitCode : null;
      result.signal = signal;
      // The wrapper may exit before its descendants; leave escalation armed if the group still exists.
      if (escalation === undefined || !signalGroup(0)) complete();
    });
  });
}
