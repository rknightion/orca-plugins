import { createHash } from 'node:crypto';
import type { CheckState } from './protocol.ts';

export type Acknowledgement = { id: string; fingerprint: string; at: number };
export const acknowledgementKey = 'drift.acknowledgements';

export function failureFingerprint({ result, exitCode, outputTail, cause }:
  Pick<CheckState, 'result' | 'exitCode' | 'outputTail' | 'cause'>): string | undefined {
  if (result !== 'drift' && result !== 'error') return;
  // The boundaries stand for digit runs, without colliding with a literal placeholder in the tail.
  const normalised = outputTail.split(/[0-9]+/);
  // Keep existing fingerprints for failures without a bounded cause.
  const parts = cause === null ? [result, exitCode, normalised] : [result, exitCode, normalised, cause];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export function restoreAcknowledgements(value: unknown): Map<string, Acknowledgement> {
  const records = new Map<string, Acknowledgement>();
  if (!Array.isArray(value)) return records;
  for (const item of value as unknown[]) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const { id, fingerprint, at } = item as Record<string, unknown>;
    if (typeof id !== 'string' || !id.trim() || typeof fingerprint !== 'string' ||
        !/^[0-9a-f]{64}$/.test(fingerprint) || typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0) continue;
    const old = records.get(id);
    if (!old || old.at < at) records.set(id, { id, fingerprint, at });
  }
  return records;
}
