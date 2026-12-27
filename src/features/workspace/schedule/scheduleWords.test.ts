import { describe, expect, it } from 'vitest';
import type { Schedule } from './runs';
import { daysOfExpression, expressionOfDays } from './scheduleForm';
import {
  everyMsOf, firstRunsSentence, howOften, intervalOf, nextRunsSentence, runDay, runLabel, scheduleInWords, scheduleOnTwoClocks, wordsNameTime,
} from './scheduleWords';

const MINUTE = 60_000;
/** A Monday. */
const NOW = Date.parse('2026-11-23T10:26:00Z');
const at = (time: string) => Date.parse(`${time}:00Z`);

const words = (schedule: Schedule) => scheduleInWords(schedule, NOW, 'UTC');
const cron = (expr: string, tz?: string): Schedule => ({ kind: 'cron', expr, ...(tz ? { tz } : {}) });

describe('scheduleInWords', () => {
  it.each([
    ['0 8 * * 1-5', 'Weekdays at 8:00 am'],
    ['0 9 * * 1', 'Mondays at 9:00 am'],
    ['0 9 * * 7', 'Sundays at 9:00 am'],
    ['0 9 * * 0', 'Sundays at 9:00 am'],
    ['0 9 * * 6,0', 'Weekends at 9:00 am'],
    ['0 9 * * mon,wed,fri', 'Mon, Wed and Fri at 9:00 am'],
    ['0 9,13 * * *', 'Every day at 9:00 am and 1:00 pm'],
    ['0 9 1 * *', 'On the 1st of every month at 9:00 am'],
    ['*/15 * * * *', 'Every 15 minutes'],
    ['5 * * * *', 'Every hour, at 5 minutes past'],
    ['*/15 9-17 * * 1-5', 'When “*/15 9-17 * * 1-5” matches'],
  ])('reads %s as the brief does', (expr, expected) => {
    expect(words(cron(expr))).toBe(expected);
  });

  it.each([
    [30, 'Every 30 minutes'], [60, 'Every hour'], [90, 'Every 90 minutes'], [1, 'Every minute'], [120, 'Every 2 hours'],
    [1440, 'Every day'], [2880, 'Every 2 days'], [0.75, 'Every 45 seconds'],
  ])('reads an interval of %d minutes', (minutes, expected) => {
    expect(words({ kind: 'every', everyMs: minutes * MINUTE })).toBe(expected);
  });

  it('reads a one-time date on the clock of the reader, with the year when it is another one', () => {
    const once: Schedule = { kind: 'at', at: '2026-11-27T14:00:00Z' };
    expect(words(once)).toBe('Once, on Friday, November 27 at 2:00 pm');
    expect(scheduleInWords(once, NOW, 'Asia/Tokyo')).toBe('Once, on Friday, November 27 at 11:00 pm');
    expect(words({ kind: 'at', at: '2027-01-04T08:00:00Z' })).toBe('Once, on Monday, January 4, 2027 at 8:00 am');
  });

  it.each([
    ['0 0 8 * * 1-5', 'Weekdays at 8:00 am'],
    ['@daily', 'Every day at 12:00 am'],
    ['@hourly', 'Every hour'],
    ['* * * * *', 'Every minute'],
    ['1 * * * *', 'Every hour, at 1 minute past'],
    ['0,30 9 * * 2,4', 'Tue and Thu at 9:00 am and 9:30 am'],
    ['0 9 * * 1,2,3,4,5', 'Weekdays at 9:00 am'],
    ['0 9 2,3,11,22 * *', 'On the 2nd, 3rd, 11th and 22nd of every month at 9:00 am'],
    ['0 */2 * * *', 'Every 2 hours'],
    ['0 0,12 * * *', 'Every day at 12:00 am and 12:00 pm'],
    // The gateway runs this every day, so that is what it says.
    ['0 9 ? * 1', 'Every day at 9:00 am'],
  ])('says what %s does, however it is written', (expr, expected) => {
    expect(words(cron(expr))).toBe(expected);
  });

  it.each([
    // The minutes 56 and 0 are 4 apart, so "every 7 minutes" would not be true.
    '*/7 * * * *', '0 */5 * * *', '0 9 1 1 *', '0 9 L * *', '0 9 1 * 1', '30 0 9 * * *', '0 9 * * 1#2', '0 9 * * * 2027', 'not a schedule at all',
  ])('quotes %s instead of guessing', (expr) => {
    expect(words(cron(expr))).toBe(`When “${expr}” matches`);
  });
});

describe('howOften', () => {
  it.each([
    [cron('0 8 * * 1-5'), 'weekdays'], [cron('0 9 * * 1'), 'Mondays'], [cron('0 9 * * mon,wed,fri'), 'Mon, Wed and Fri'],
    [cron('0 9 * * *'), 'every day'], [cron('5 * * * *'), 'every hour'], [cron('0 9 1 * *'), 'on the 1st of every month'],
    [cron('0 9 1 1 *'), 'when “0 9 1 1 *” matches'], [{ kind: 'every', everyMs: 30 * MINUTE }, 'every 30 minutes'],
    [{ kind: 'at', at: '2026-11-27T14:00:00Z' }, 'once'],
  ] as Array<[Schedule, string]>)('%j is %s', (schedule, expected) => {
    expect(howOften(schedule)).toBe(expected);
  });
});

describe('scheduleOnTwoClocks', () => {
  const both = (schedule: Schedule, server: string | undefined, reader: string, now = NOW) => scheduleOnTwoClocks(schedule, now, server, reader).text;

  it('says both when the clocks differ', () => {
    expect(scheduleOnTwoClocks(cron('0 8 * * 1-5'), NOW, 'UTC', 'Europe/Istanbul')).toEqual({
      words: 'Weekdays at 8:00 am', clock: 'server time', here: '11:00 am', text: 'Weekdays at 8:00 am, server time. Here that is 11:00 am.',
    });
  });

  it('says one while they show the same', () => {
    expect(both(cron('0 8 * * 1-5'), 'UTC', 'UTC')).toBe('Weekdays at 8:00 am');
    // In winter London shows UTC, in summer it does not.
    expect(both(cron('0 8 * * *'), 'UTC', 'Europe/London')).toBe('Every day at 8:00 am');
    expect(both(cron('0 8 * * *'), 'UTC', 'Europe/London', at('2026-07-01T00:00'))).toBe('Every day at 8:00 am, server time. Here that is 9:00 am.');
  });

  it('names the zone the cron was given', () => {
    expect(both(cron('0 23 * * 1', 'America/New_York'), 'UTC', 'Europe/Istanbul')).toBe('Mondays at 11:00 pm, New York time. Here that is 7:00 am the next day.');
    expect(both(cron('0 1 * * 1', 'UTC'), 'Asia/Tokyo', 'America/New_York')).toBe('Mondays at 1:00 am, UTC. Here that is 8:00 pm the day before.');
  });

  it('gives every time of day, with its own day', () => {
    expect(both(cron('0 9,13 * * *'), 'UTC', 'Europe/Istanbul')).toBe('Every day at 9:00 am and 1:00 pm, server time. Here that is 12:00 pm and 4:00 pm.');
    expect(both(cron('0 9,23 * * 1-5'), 'UTC', 'Europe/Istanbul')).toBe('Weekdays at 9:00 am and 11:00 pm, server time. Here that is 12:00 pm and 2:00 am the next day.');
  });

  it('leaves the clock out where it makes no difference', () => {
    expect(both(cron('*/15 * * * *'), 'UTC', 'Europe/Istanbul')).toBe('Every 15 minutes');
    expect(both(cron('5 * * * *'), 'UTC', 'Europe/Istanbul')).toBe('Every hour, at 5 minutes past');
    expect(both(cron('5 * * * *'), 'UTC', 'Asia/Kolkata')).toBe('Every hour, at 5 minutes past, server time. Here that is 35 minutes past.');
    expect(both({ kind: 'every', everyMs: 30 * MINUTE }, 'UTC', 'Asia/Tokyo')).toBe('Every 30 minutes');
    expect(both({ kind: 'at', at: '2026-11-27T14:00:00Z' }, 'UTC', 'Europe/Istanbul')).toBe('Once, on Friday, November 27 at 5:00 pm');
  });

  it('names the clock alone when the time here cannot be told', () => {
    expect(both(cron('0 8 * * *'), undefined, 'Europe/Istanbul')).toBe('Every day at 8:00 am, server time.');
    expect(both(cron('*/15 9-17 * * 1-5'), 'UTC', 'Europe/Istanbul')).toBe('When “*/15 9-17 * * 1-5” matches, server time.');
  });
});

describe('run times', () => {
  it('names a run by its time, its weekday or its date', () => {
    expect(runLabel(at('2026-11-23T16:00'), NOW, 'UTC')).toBe('4:00 pm');
    expect(runLabel(at('2026-11-24T08:00'), NOW, 'UTC')).toBe('Tue 8:00 am');
    expect(runLabel(at('2026-11-29T08:00'), NOW, 'UTC')).toBe('Sun 8:00 am');
    // Less than seven times 24 hours away, but on the same weekday as today.
    expect(runLabel(at('2026-11-30T08:00'), NOW, 'UTC')).toBe('Nov 30');
    expect(runLabel(at('2026-11-22T18:45'), NOW, 'UTC')).toBe('Sun 6:45 pm');
    expect(runLabel(at('2028-02-29T08:00'), NOW, 'UTC')).toBe('Feb 29, 2028');
  });

  it('counts the days on the clock of the reader', () => {
    expect(runLabel(at('2026-11-23T22:00'), NOW, 'Europe/Istanbul')).toBe('Tue 1:00 am');
    expect(runDay(at('2026-11-30T14:00'), NOW, 'UTC')).toBe('Mon Nov 30');
  });

  it('lists the next runs', () => {
    expect(nextRunsSentence([at('2026-11-23T10:45'), at('2026-11-23T11:15'), at('2026-11-23T11:45')], NOW, 'UTC')).toBe('Next at 10:45 am, 11:15 am and 11:45 am.');
    expect(nextRunsSentence([at('2026-11-24T08:00'), at('2026-11-25T08:00')], NOW, 'UTC')).toBe('Next tomorrow and Wed Nov 25.');
    expect(nextRunsSentence([at('2026-11-27T08:00'), at('2026-11-30T08:00')], NOW, 'UTC')).toBe('Next on Fri Nov 27 and Mon Nov 30.');
    expect(nextRunsSentence([at('2026-11-23T22:00'), at('2026-11-24T10:00')], NOW, 'UTC')).toBe('Next today at 10:00 pm and tomorrow at 10:00 am.');
    expect(nextRunsSentence([at('2026-11-23T13:00'), at('2026-11-24T09:00'), at('2026-11-24T13:00')], NOW, 'UTC')).toBe('Next today at 1:00 pm, tomorrow at 9:00 am and 1:00 pm.');
    // A quoted expression does not say the time, so each run does
    expect(nextRunsSentence([at('2026-11-24T08:00'), at('2026-11-25T08:00')], NOW, 'UTC', false)).toBe('Next tomorrow at 8:00 am and Wed Nov 25 at 8:00 am.');
    expect(nextRunsSentence([], NOW, 'UTC')).toBe('');
  });

  it.each<[string, Schedule, string, string[], boolean]>([
    ['the time that is said', cron('0 23 * * *'), 'UTC', ['2026-11-23T23:00', '2026-11-24T23:00'], true],
    ['a retry at another time', cron('0 23 * * *'), 'UTC', ['2026-11-24T00:05'], false],
    ['a start that is put off', cron('0 8 * * 1-5'), 'UTC', ['2026-11-24T08:03', '2026-11-25T08:03'], false],
    ['one of two times', cron('0 9,13 * * *'), 'UTC', ['2026-11-24T13:00'], false],
    ['a quoted expression', cron('*/15 9-17 * * 1-5'), 'UTC', ['2026-11-24T09:00'], false],
    ['an interval', { kind: 'every', everyMs: 90 * MINUTE }, 'UTC', ['2026-11-24T09:00'], false],
    ['the time here of a cron on another clock', cron('0 8 * * *'), 'Europe/Istanbul', ['2026-11-24T08:00', '2026-11-25T08:00'], true],
    ['a retry of one on another clock', cron('0 8 * * *'), 'Europe/Istanbul', ['2026-11-24T05:00'], false],
    ['one time', { kind: 'at', at: '2026-11-27T14:00:00Z' }, 'UTC', ['2026-11-27T14:00'], true],
  ])('knows whether the words name the time of %s', (_, schedule, zone, runs, named) => {
    expect(wordsNameTime(scheduleOnTwoClocks(schedule, NOW, 'UTC', zone), runs.map(at), zone)).toBe(named);
  });

  it('promises nothing for a cron that is off', () => {
    const nights = [at('2026-11-23T23:00'), at('2026-11-24T23:00'), at('2026-11-25T23:00')];
    expect(firstRunsSentence(nights, NOW, 'UTC', 'in 12 hours', false, false)).toBe('Once it is on, it first runs at 11:00 pm. Then Tue Nov 24 and Wed Nov 25.');
    expect(firstRunsSentence([at('2026-12-03T18:30')], NOW, 'UTC', '', true, false)).toBe('Once it is on, it runs on Thursday, December 3 at 6:30 pm.');
  });

  it('says when a new cron runs first', () => {
    const mondays = [at('2026-11-23T18:30'), at('2026-11-30T18:30'), at('2026-12-07T18:30')];
    expect(firstRunsSentence(mondays, NOW, 'UTC', 'in 8 hours')).toBe('First run at 6:30 pm, in 8 hours. Then Mon Nov 30 and Mon Dec 7.');
    expect(firstRunsSentence([at('2026-11-24T09:00'), at('2026-11-24T13:00'), at('2026-11-25T09:30')], NOW, 'UTC')).toBe('First run on Tue Nov 24 at 9:00 am. Then 1:00 pm and Wed Nov 25 at 9:30 am.');
    // A time is left out only when all of them have it
    expect(firstRunsSentence([at('2026-11-23T13:00'), at('2026-11-24T09:00'), at('2026-11-24T13:00')], NOW, 'UTC')).toBe('First run at 1:00 pm. Then Tue Nov 24 at 9:00 am and 1:00 pm.');
    expect(firstRunsSentence([at('2026-11-24T09:00')], NOW, 'UTC', '', false)).toBe('First run on Tuesday, November 24 at 9:00 am.');
    expect(firstRunsSentence([], NOW, 'UTC')).toBe('');
  });

  it('says when a one-time cron runs', () => {
    expect(firstRunsSentence([at('2026-12-03T18:30')], NOW, 'UTC')).toBe('Runs on Thursday, December 3 at 6:30 pm.');
    expect(firstRunsSentence([at('2026-11-23T18:30')], NOW, 'UTC', 'in 8 hours')).toBe('Runs at 6:30 pm, in 8 hours.');
  });
});

describe('the form', () => {
  it('opens one time of day on weekdays as Days', () => {
    expect(daysOfExpression('0 8 * * 1-5')).toEqual({ days: [1, 2, 3, 4, 5], time: { hour: 8, minute: 0 } });
    expect(daysOfExpression('30 9 * * 0')).toEqual({ days: [0], time: { hour: 9, minute: 30 } });
    expect(daysOfExpression('0 9 * * *')?.days).toEqual([1, 2, 3, 4, 5, 6, 0]);
    expect(daysOfExpression('@weekly')).toEqual({ days: [0], time: { hour: 0, minute: 0 } });
  });

  it.each(['0 9,13 * * *', '0 9 1 * *', '*/15 * * * *', '0 9 * 1 1', '0 9 1 * 1', '0 9 * * 1#2', '30 0 9 * * *', '0 9 * *'])('opens %s as Expression', (expr) => {
    expect(daysOfExpression(expr)).toBeNull();
  });

  it('writes the days back', () => {
    const time = { hour: 8, minute: 5 };
    expect(expressionOfDays({ days: [5, 4, 3, 2, 1], time })).toBe('5 8 * * 1-5');
    expect(expressionOfDays({ days: [6, 0], time })).toBe('5 8 * * 6,0');
    expect(expressionOfDays({ days: [0, 1, 2, 3, 4, 5, 6], time })).toBe('5 8 * * *');
    expect(expressionOfDays({ days: [5, 1], time })).toBe('5 8 * * 1,5');
    expect(expressionOfDays({ days: [], time })).toBeNull();
  });

  it('keeps an expression as it was written while it means the same', () => {
    const opened = '0 9 * * mon,wed,fri';
    const days = daysOfExpression(opened)!;
    expect(expressionOfDays(days, opened)).toBe(opened);
    expect(expressionOfDays({ ...days, time: { hour: 10, minute: 0 } }, opened)).toBe('0 10 * * 1,3,5');
    expect(expressionOfDays({ ...days, days: [1, 3] }, opened)).toBe('0 9 * * 1,3');
  });

  it('takes an interval apart and puts it together again', () => {
    expect(intervalOf(45_000)).toEqual({ count: 45, unit: 'second' });
    expect(intervalOf(90 * MINUTE)).toEqual({ count: 90, unit: 'minute' });
    expect(intervalOf(1500)).toEqual({ count: 1.5, unit: 'second' });
    for (const everyMs of [1, 1500, 45_000, 90 * MINUTE, 7 * 1440 * MINUTE]) {
      const { count, unit } = intervalOf(everyMs);
      expect(everyMsOf(count, unit)).toBe(everyMs);
    }
  });
});
