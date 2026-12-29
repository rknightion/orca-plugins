import { failureCauseLabels } from './protocol.ts';
import type { CheckState, DriftModel } from './protocol.ts';

export function deriveStatus(checks: CheckState[], configError: string | null, now: number): DriftModel['status'] {
  const clock = new Date(now);
  const time = [clock.getHours(), clock.getMinutes()].map(part => String(part).padStart(2, '0')).join(':');
  const updated = `updated ${time}`;
  if (configError !== null) return { text: 'config error', tone: 'danger', tooltip: `${configError}\n${updated}` };
  if (checks.length === 0) return { text: 'no checks', tone: 'neutral', tooltip: `No checks configured\n${updated}` };

  let drift = 0;
  let errors = 0;
  const reasons: string[] = [];
  const notes: string[] = [];
  for (const check of checks) {
    if (check.acknowledged && (check.result === 'drift' || check.result === 'error')) continue;
    if (check.result === 'ok') {
      if (check.truncated) notes.push(`${check.label}: Output truncated`);
      continue;
    }
    if (check.result === 'drift') drift++;
    if (check.result === 'error') errors++;
    const first = check.outputTail.split('\n', 1)[0];
    const fallback = check.result === 'error' && check.exitCode !== null ? `exit code ${check.exitCode}` : check.result;
    const detail = first || (check.cause ? '' : fallback);
    const summary = [check.cause && failureCauseLabels[check.cause], check.truncated && 'Output truncated', detail]
      .filter(Boolean).join(' · ');
    reasons.push(`${check.label}: ${summary}`);
  }
  const tooltip = [...reasons, ...notes, updated].join('\n');
  if (drift || errors) {
    const text = ['drift', drift ? String(drift) : '', errors ? `?${errors}` : ''].filter(Boolean).join(' ');
    return { text, tone: 'warning', tooltip };
  }
  if (reasons.length) return { text: 'drift …', tone: 'neutral', tooltip };
  return { text: 'drift ok', tone: 'success', tooltip };
}
