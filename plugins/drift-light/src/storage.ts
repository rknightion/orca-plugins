import type { JsonValue } from 'orca';
import type { OrcaWorkerApi } from 'orca/worker';

let pending: Promise<void> = Promise.resolve();

// A replacement activation in this worker module reads after the outgoing activation's writes.
function serialise<T>(operation: () => Promise<T>): Promise<T> {
  const result = pending.then(operation);
  pending = result.then(() => {}, () => {});
  return result;
}

export function serialStorage(storage: OrcaWorkerApi['storage']) {
  return {
    get: (key: string) => serialise(() => storage.get(key)),
    set: (key: string, value: JsonValue) => serialise(() => storage.set(key, value)),
  };
}
