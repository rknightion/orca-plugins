import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';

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

export function run(
  argv: string[], { timeoutMs = 30_000, maxBytes = 1024 * 1024 }: { timeoutMs?: number; maxBytes?: number } = {},
): Promise<RunResult> {
  const started = performance.now();
  const result: RunResult = {
    exitCode: null, signal: null, stdout: '', stderr: '', durationMs: 0,
    timedOut: false, truncated: false, spawnError: null,
  };
  const finish = () => ({ ...result, durationMs: performance.now() - started });

  let child;
  try {
    child = spawn(argv[0], argv.slice(1), { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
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
    const timeout = setTimeout(() => {
      result.timedOut = true;
      child.kill('SIGTERM');
      escalation = setTimeout(() => {
        child.kill('SIGKILL');
        // Descendants can hold the pipes after the child has exited.
        child.stdout.destroy();
        child.stderr.destroy();
      }, 5_000);
    }, timeoutMs);

    child.on('error', (error) => { result.spawnError = error.message; });
    child.once('close', (exitCode, signal) => {
      clearTimeout(timeout);
      clearTimeout(escalation);
      // Node can report a negative libuv code on spawn failure, not a process exit code.
      result.exitCode = exitCode !== null && exitCode >= 0 ? exitCode : null;
      result.signal = signal;
      result.stdout = stdout();
      result.stderr = stderr();
      resolve(finish());
    });
  });
}
