// The restore prompt's "{when}" (docs/ui/recovery-prompt.md section 2).
import { RECOVERY } from './strings';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const sameDay = (a: Date, b: Date): boolean =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/**
 * How long ago `savedAt` was, seen at `now`, and the time as ISO 8601. The copy is untrusted: a time in the future, or
 * one no `Date` holds, counts as just now.
 */
export function recoveryWhen(savedAt: number, now: number): { text: string; dateTime: string } {
  const at = Number.isFinite(new Date(savedAt).getTime()) ? Math.min(savedAt, now) : now;
  const then = new Date(at);
  return { text: describe(then, new Date(now)), dateTime: then.toISOString() };
}

function describe(then: Date, now: Date): string {
  const age = now.getTime() - then.getTime();
  if (age < MINUTE) {
    return RECOVERY.when.underAMinute;
  }
  if (age < HOUR) {
    const count = Math.floor(age / MINUTE);
    return count === 1 ? RECOVERY.when.oneMinute : RECOVERY.when.minutes.replace('{count}', String(count));
  }
  const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(then);
  if (sameDay(then, now)) {
    return RECOVERY.when.today.replace('{time}', time);
  }
  // By calendar, not by 24 hours: a day with a clock change is longer or shorter.
  if (sameDay(then, new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) {
    return RECOVERY.when.yesterday.replace('{time}', time);
  }
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(then);
  return RECOVERY.when.earlier.replace('{date}', date).replace('{time}', time);
}
