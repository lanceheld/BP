import { describe, expect, it } from 'vitest';
import { recoveryWhen } from './recovery-time';

/** Local time, so the calendar days hold in every time zone. */
const at = (day: number, hour: number, minute = 0, second = 0) =>
  new Date(2026, 2, day, hour, minute, second).getTime();
const time = (ms: number) => new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(ms);
const date = (ms: number) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(ms);

const now = at(10, 15, 30);

describe('recoveryWhen', () => {
  it.each<[string, number, string]>([
    ['now', now, 'less than a minute ago'],
    ['59 seconds ago', now - 59_000, 'less than a minute ago'],
    ['in the future', now + 3_600_000, 'less than a minute ago'],
    ['1 minute ago', now - 60_000, '1 minute ago'],
    ['119 seconds ago', now - 119_000, '1 minute ago'],
    ['2 minutes ago', now - 120_000, '2 minutes ago'],
    ['59 minutes ago', now - 59 * 60_000 - 59_000, '59 minutes ago'],
    ['an hour ago', at(10, 14, 30), `today at ${time(at(10, 14, 30))}`],
    ['just after midnight', at(10, 0, 0), `today at ${time(at(10, 0, 0))}`],
    ['just before midnight', at(9, 23, 59), `yesterday at ${time(at(9, 23, 59))}`],
    ['early yesterday', at(9, 0, 0), `yesterday at ${time(at(9, 0, 0))}`],
    ['two days ago', at(8, 23, 59), `on ${date(at(8, 23, 59))} at ${time(at(8, 23, 59))}`],
  ])('%s', (_what, savedAt, text) => {
    expect(recoveryWhen(savedAt, now).text).toBe(text);
  });

  it('counts minutes across midnight', () => {
    expect(recoveryWhen(at(9, 23, 50), at(10, 0, 10)).text).toBe('20 minutes ago');
  });

  it('gives the time as ISO 8601, never later than now', () => {
    expect(recoveryWhen(now - 120_000, now).dateTime).toBe(new Date(now - 120_000).toISOString());
    expect(recoveryWhen(now + 120_000, now).dateTime).toBe(new Date(now).toISOString());
    expect(recoveryWhen(1e20, now)).toEqual({ text: 'less than a minute ago', dateTime: new Date(now).toISOString() });
  });
});
