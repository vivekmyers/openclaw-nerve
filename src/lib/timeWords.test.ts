import { describe, expect, it } from 'vitest';
import {
  daysFrom,
  durationInWords,
  formatClock,
  formatDate,
  formatDay,
  formatDayClock,
  formatDuration,
  formatNearDay,
  formatRunningClock,
  formatTimeLeft,
  formatWeekday,
  formatWhen,
  timeInWords,
} from './timeWords';

const at = (day: number, hour = 0, minute = 0, second = 0, month = 10, year = 2026) =>
  new Date(year, month, day, hour, minute, second).getTime();
/** Monday, November 23 2026, 10:26 am, the clock of the design. */
const NOW = at(23, 10, 26);

describe('clocks and days', () => {
  it('writes a 12-hour time with lowercase am or pm', () => {
    expect([at(23, 8, 5), at(23), at(23, 23, 59)].map(formatClock)).toEqual(['8:05 am', '12:00 am', '11:59 pm']);
  });

  it('writes weekdays, dates and days', () => {
    expect(formatWeekday(NOW)).toBe('Monday');
    expect(formatWeekday(NOW, 'short')).toBe('Mon');
    expect(formatDate(NOW, NOW)).toBe('November 23');
    expect(formatDate(NOW, NOW, 'short')).toBe('Nov 23');
    expect(formatDay(NOW, NOW)).toBe('Monday, November 23');
  });

  it('adds the year only when it is another one', () => {
    expect(formatDay(at(2, 9, 0, 0, 0, 2027), NOW)).toBe('Saturday, January 2, 2027');
  });

  it('counts calendar days, not spans of 24 hours', () => {
    expect(daysFrom(at(24, 0, 1), at(23, 23, 59))).toBe(1);
    expect(daysFrom(at(22, 23, 59), at(23, 0, 1))).toBe(-1);
    expect(daysFrom(at(23, 23, 59), at(23, 0, 1))).toBe(0);
  });

  it('names the days next to now', () => {
    expect([22, 23, 24, 27].map((day) => formatNearDay(at(day, 12), NOW)))
      .toEqual(['Yesterday', 'Today', 'Tomorrow', 'Friday, November 27']);
  });

  it('puts the weekday before a time on another day', () => {
    expect(formatDayClock(at(23, 7, 57), NOW)).toBe('7:57 am');
    expect(formatDayClock(at(21, 7, 57), NOW)).toBe('Sat 7:57 am');
  });

  it('ends a lane with the weekday, or the date from a week on', () => {
    expect(formatWhen(at(23, 16), NOW)).toBe('4:00 pm');
    expect(formatWhen(at(24, 8), NOW)).toBe('Tue 8:00 am');
    expect(formatWhen(at(30, 9), NOW)).toBe('Nov 30');
  });
});

describe('durations', () => {
  it.each([
    [46_000, '46s'],
    [112_000, '1m 52s'],
    [125 * 60_000, '2h 05m'],
    [8_400, '8s'],
    [59_600, '1m 00s'],
    [3_599_800, '1h 00m'],
    [420, '0.4s'],
    [0, '0.1s'],
  ])('writes %i ms as %s', (ms, words) => {
    expect(formatDuration(ms)).toBe(words);
  });

  it('writes nothing for a length nobody recorded', () => {
    expect([null, undefined, NaN, -5].map(formatDuration)).toEqual(['', '', '', '']);
  });

  it('writes a running clock', () => {
    expect([9_000, 307_999, 3_907_000, -1].map(formatRunningClock)).toEqual(['0:09', '5:07', '1:05:07', '0:00']);
  });

  it('counts the time left in minutes, and in seconds under two minutes', () => {
    expect([11.5 * 60_000, 120_000, 107_400, 0, -5, 5 * 3_600_000].map(formatTimeLeft))
      .toEqual(['11 min left', '2 min left', '1:48 left', '0:00 left', '0:00 left', '5 hours left']);
  });

  it('says a length in words', () => {
    expect([30_000, 60_000, 19 * 60_000, 5 * 3_600_000, 72 * 3_600_000].map(durationInWords))
      .toEqual(['30 seconds', '1 minute', '19 minutes', '5 hours', '3 days']);
  });
});

describe('timeInWords', () => {
  it.each([
    [at(23, 10, 45), 'at 10:45 am, in 19 minutes'],
    [at(23, 10, 27), 'at 10:27 am, in 1 minute'],
    [at(23, 10, 15), 'at 10:15 am, 11 minutes ago'],
    [NOW, 'at 10:26 am, now'],
    [at(23, 14, 30), 'at 2:30 pm'],
    [at(24, 8), 'tomorrow at 8:00 am'],
    [at(22, 18, 45), 'yesterday at 6:45 pm'],
    [at(27, 14), 'on Friday at 2:00 pm'],
    [at(30, 9), 'on November 30 at 9:00 am'],
  ])('says %i as "%s"', (ts, words) => {
    expect(timeInWords(ts, NOW)).toBe(words);
  });

  it('counts between the minutes the clocks show', () => {
    expect(timeInWords(at(23, 10, 45), at(23, 10, 26, 40))).toBe('at 10:45 am, in 19 minutes');
  });
});
