// Extended calendar date/time, with optional seconds, fraction and UTC offset.
// Interpret offsetless input as UTC, never in the worker's local time zone.
const dateTime = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?(?:Z|([+-])(\d{2})(?::?(\d{2}))?)?$/;

export function parseDateTime(value: string): number | null {
  const match = dateTime.exec(value);
  if (!match || match[0] !== value) return null;
  const [, y, m, d, h, min, sec = '0', fraction = '', sign, offsetH = '0', offsetM = '0'] = match;
  if (y === undefined || m === undefined || d === undefined || h === undefined || min === undefined) return null;
  if (+m < 1 || +m > 12 || +d < 1 || +d > 31 || +h > 23 || +min > 59 || +sec > 59
    || +offsetH > 23 || +offsetM > 59) return null;

  // setUTCFullYear, unlike Date.UTC, leaves years 0 to 99 alone.
  const date = new Date(0);
  date.setUTCFullYear(+y, +m - 1, +d);
  if (date.getUTCMonth() !== +m - 1) return null; // Reject calendar overflow, including non-leap days.
  date.setUTCHours(+h, +min, +sec, +fraction.slice(0, 3).padEnd(3, '0'));
  const offsetMinutes = (+offsetH * 60 + +offsetM) * (sign === '-' ? -1 : 1);
  return date.getTime() - offsetMinutes * 60_000;
}

export function parseWaiting(message: string | null): { what: string; deadline: number } | null {
  const trimmed = message?.trimEnd();
  if (!trimmed) return null;
  const line = trimmed.slice(trimmed.lastIndexOf('\n') + 1);
  const match = /^WAITING:[ \t]+(.+)[ \t]+until[ \t]+(\S+)$/.exec(line);
  const what = match?.[1]?.trim();
  const until = match?.[2];
  if (!what || until === undefined) return null;
  const deadline = parseDateTime(until);
  return deadline === null ? null : { what, deadline };
}
