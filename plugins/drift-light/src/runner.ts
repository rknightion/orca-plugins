import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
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

export function run(argv: string[], { timeoutMs = 30_000, maxBytes = 1024 * 1024 } = {}): Promise<RunResult> {
  return new Promise(resolve => {
    const started = performance.now();
    let timedOut = false;
    let truncated = false;
    let spawnError: string | null = null;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let escalation: ReturnType<typeof setTimeout> | undefined;

    function capture() {
      const parts: Buffer[] = [];
      let bytes = 0;
      let cut = false;
      return {
        append(chunk: Buffer) {
          const length = Math.min(chunk.length, maxBytes - bytes);
          if (length) parts.push(chunk.subarray(0, length));
          bytes += length;
          if (length < chunk.length) truncated = cut = true;
        },
        text() {
          const data = Buffer.concat(parts, bytes);
          // Don't insert a replacement character for a code point cut by our cap.
          return cut ? new StringDecoder('utf8').write(data) : data.toString('utf8');
        },
      };
    }

    const stdout = capture();
    const stderr = capture();
    function finish(exitCode: number | null, signal: string | null) {
      clearTimeout(timeout);
      clearTimeout(escalation);
      resolve({ exitCode, signal, stdout: stdout.text(), stderr: stderr.text(),
        durationMs: Math.round(performance.now() - started), timedOut, truncated, spawnError });
    }

    try {
      const grouped = process.platform !== 'win32';
      const [command, ...args] = argv;
      if (command === undefined) throw new TypeError('missing executable');
      const child = spawn(command, args, { shell: false, detached: grouped, stdio: ['ignore', 'pipe', 'pipe'] });
      const signalGroup = (signal: NodeJS.Signals | 0): boolean => {
        if (!grouped) return signal !== 0 && child.kill(signal);
        if (child.pid === undefined) return false;
        try {
          return process.kill(-child.pid, signal);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'ESRCH') return false;
          if (signal !== 0) spawnError ??= `could not signal command process group: ${code ?? 'unknown error'}`;
          return true;
        }
      };
      let closed: { code: number | null; signal: string | null } | undefined;
      child.stdout.on('data', stdout.append);
      child.stderr.on('data', stderr.append);
      child.on('error', error => { spawnError = error.message; });
      child.once('close', (code, signal) => {
        closed = { code: code !== null && code >= 0 ? code : null, signal };
        if (escalation === undefined || !signalGroup(0)) finish(closed.code, closed.signal);
      });
      timeout = setTimeout(() => {
        timedOut = true;
        signalGroup('SIGTERM');
        escalation = setTimeout(() => {
          escalation = undefined;
          signalGroup('SIGKILL');
          // A subprocess that left the process group may still hold these pipes.
          child.stdout.destroy();
          child.stderr.destroy();
          if (closed) finish(closed.code, closed.signal);
        }, 5_000);
      }, timeoutMs);
    } catch (error) {
      spawnError = String(error);
      finish(null, null);
    }
  });
}

// Resize the same queue on reload so pending jobs still share slots with old in-flight jobs.
export function createLimiter(limit: number) {
  let active = 0;
  const queue: Array<{ ready: () => boolean; start: () => Promise<void> }> = [];
  function drain() {
    while (active < limit) {
      const index = queue.findIndex(job => job.ready());
      if (index === -1) break;
      const [job] = queue.splice(index, 1);
      if (!job) break;
      active++;
      void job.start().finally(() => { active--; drain(); });
    }
  }
  return {
    schedule<T>(task: () => Promise<T>, ready = () => true): Promise<T> {
      return new Promise((resolve, reject) => {
        queue.push({ ready, async start() {
          try { resolve(await task()); } catch (error) { reject(error); }
        } });
        drain();
      });
    },
    setLimit(n: number) { limit = n; drain(); },
  };
}

export function limiter(n: number): <T>(task: () => Promise<T>) => Promise<T> {
  return createLimiter(n).schedule;
}
