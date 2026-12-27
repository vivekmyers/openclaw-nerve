/** When a cron runs, in the words of the Crons panel, for a table column: "Every 30 minutes", "Weekdays at 08:00". */

import { clockInWords, readerTimeZone, scheduleInWords, scheduleOnTwoClocks, wallTime, type Schedule } from '@/features/workspace/schedule';
import type { CronSchedule } from './types';

function scheduleOf({ kind, everyMs, expr, tz, at }: CronSchedule): Schedule | null {
  if (kind === 'every' && everyMs) return { kind, everyMs };
  if (kind === 'cron' && expr) return { kind, expr, ...(tz ? { tz } : {}) };
  return kind === 'at' && at ? { kind, at } : null;
}

/** The gateway may start a run some minutes after its time, to spread runs out. */
const SPREAD_MINUTES = 15;

/** Minutes since midnight of a clock in words: `8:05 am` is 485. */
function minutesOf(time: string): number {
  const match = time.match(/^(\d{1,2}):(\d\d) ([ap]m)$/);
  if (match === null) return Number.NaN;
  return (Number(match[1]) % 12 + (match[3] === 'pm' ? 12 : 0)) * 60 + Number(match[2]);
}

/** Whether the next run falls on one of the clock times in `words` as a clock in `zone` shows it. */
function fallsOn(words: string, nextRunAtMs: number, zone: string): boolean {
  const next = minutesOf(clockInWords(wallTime(nextRunAtMs, zone)));
  const times = (words.match(/\b\d{1,2}:\d\d [ap]m\b/g) ?? []).map(minutesOf).filter((minutes) => !Number.isNaN(minutes));
  return times.length === 0 || Number.isNaN(next) || times.some((time) => (next - time + 1440) % 1440 <= SPREAD_MINUTES);
}

/**
 * The schedule in words. A clock time is in the cron's own time zone, named when it is not `here`. A
 * cron that names none goes by the server's clock, which the next run tells apart from this one.
 */
export function scheduleWords(schedule: CronSchedule | null, nextRunAtMs: number | null = null, here = readerTimeZone()): string {
  const known = schedule && scheduleOf(schedule);
  if (!known) return '';
  const now = nextRunAtMs ?? Date.now();
  const isHere = nextRunAtMs === null || fallsOn(scheduleInWords(known, now, here), nextRunAtMs, here);
  const { words, clock } = scheduleOnTwoClocks(known, now, isHere ? here : undefined, here);
  return clock ? `${words}, ${clock}` : words;
}
