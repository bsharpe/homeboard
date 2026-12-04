import type { MarketData } from '../../../shared/types';
import { getDateKeyInTimeZone } from './date';

export const MARKET_TIME_ZONE = 'America/New_York';
export const COUNTDOWN_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const CLOSE_TRANSITION_GRACE_MS = 10 * 60 * 1000; // 10 min grace for stale cache right after 4:00 PM ET

export interface MarketCountdown {
  kind: 'opens' | 'closes';
  remainingMs: number;
  label: string;
}

export interface MarketSessionStatus {
  isOpen: boolean;
  countdown: MarketCountdown | null;
}

const NY_PARTS_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: MARKET_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function getNyWallParts(date: Date): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const parts = NY_PARTS_FORMATTER.formatToParts(date);
  const read = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  const hour = read('hour');
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: hour === 24 ? 0 : hour,
    minute: read('minute'),
    second: read('second'),
  };
}

/** Convert an America/New_York wall-clock date & time to UTC epoch milliseconds. */
export function nyWallTimeToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number
): number {
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let utcMs = targetAsUtc;
  for (let i = 0; i < 2; i++) {
    const p = getNyWallParts(new Date(utcMs));
    const currentAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, 0);
    const diff = targetAsUtc - currentAsUtc;
    if (diff === 0) break;
    utcMs += diff;
  }
  return utcMs;
}

function getEasterMonthDay(year: number): [number, number] {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return [month, day];
}

function getNthWeekdayOfMonth(
  year: number,
  month: number,
  weekday: number,
  nth: number
): number {
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const offset = (weekday - firstDow + 7) % 7;
  return 1 + offset + (nth - 1) * 7;
}

function getLastWeekdayOfMonth(year: number, month: number, weekday: number): number {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const lastDow = new Date(Date.UTC(year, month - 1, lastDay)).getUTCDay();
  const offset = (lastDow - weekday + 7) % 7;
  return lastDay - offset;
}

function matchesObservedFixedHoliday(
  year: number,
  month: number,
  day: number,
  holidayMonth: number,
  holidayDay: number,
  observeSaturdayOnFriday: boolean = true
): boolean {
  const dow = new Date(Date.UTC(year, holidayMonth - 1, holidayDay)).getUTCDay();
  let obsDay = holidayDay;
  if (dow === 6 && observeSaturdayOnFriday) {
    obsDay = holidayDay - 1;
  } else if (dow === 0) {
    obsDay = holidayDay + 1;
  } else if (dow === 6 && !observeSaturdayOnFriday) {
    return false;
  }
  return month === holidayMonth && day === obsDay;
}

/** Returns true if the given NY calendar date is a standard NYSE full-day holiday. */
export function isUsMarketHoliday(year: number, month: number, day: number): boolean {
  // New Year's Day (Jan 1; Sun -> Mon Jan 2; NYSE does not close Dec 31 if Jan 1 is Sat)
  if (matchesObservedFixedHoliday(year, month, day, 1, 1, false)) return true;
  // Martin Luther King Jr. Day (3rd Monday in Jan)
  if (month === 1 && day === getNthWeekdayOfMonth(year, 1, 1, 3)) return true;
  // Presidents' Day (3rd Monday in Feb)
  if (month === 2 && day === getNthWeekdayOfMonth(year, 2, 1, 3)) return true;
  // Good Friday (Friday before Easter Sunday)
  const [easterMonth, easterDay] = getEasterMonthDay(year);
  const goodFriday = new Date(Date.UTC(year, easterMonth - 1, easterDay - 2));
  if (month === goodFriday.getUTCMonth() + 1 && day === goodFriday.getUTCDate()) return true;
  // Memorial Day (last Monday in May)
  if (month === 5 && day === getLastWeekdayOfMonth(year, 5, 1)) return true;
  // Juneteenth (June 19 observed)
  if (matchesObservedFixedHoliday(year, month, day, 6, 19)) return true;
  // Independence Day (July 4 observed)
  if (matchesObservedFixedHoliday(year, month, day, 7, 4)) return true;
  // Labor Day (1st Monday in Sep)
  if (month === 9 && day === getNthWeekdayOfMonth(year, 9, 1, 1)) return true;
  // Thanksgiving Day (4th Thursday in Nov)
  if (month === 11 && day === getNthWeekdayOfMonth(year, 11, 4, 4)) return true;
  // Christmas Day (Dec 25 observed)
  if (matchesObservedFixedHoliday(year, month, day, 12, 25)) return true;

  return false;
}

/** Returns today's standard 9:30 AM - 4:00 PM ET session in UTC ms, or null on weekends/holidays. */
export function getStandardUsMarketSession(now: Date): { startMs: number; endMs: number } | null {
  const { year, month, day } = getNyWallParts(now);
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  if (dow === 0 || dow === 6) return null;
  if (isUsMarketHoliday(year, month, day)) return null;

  return {
    startMs: nyWallTimeToUtcMs(year, month, day, 9, 30),
    endMs: nyWallTimeToUtcMs(year, month, day, 16, 0),
  };
}

export function formatMarketCountdown(remainingMs: number): string {
  const totalSec = Math.max(1, Math.ceil(remainingMs / 1000));
  if (totalSec >= 3600) {
    const hours = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    return `${hours}h ${String(mins).padStart(2, '0')}m`;
  }
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins === 0) {
    return `${secs}s`;
  }
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

function buildCountdown(kind: 'opens' | 'closes', remainingMs: number): MarketCountdown | null {
  if (remainingMs <= 0 || remainingMs > COUNTDOWN_WINDOW_MS) return null;
  const prefix = kind === 'opens' ? 'Opens in' : 'Closes in';
  return {
    kind,
    remainingMs,
    label: `${prefix} ${formatMarketCountdown(remainingMs)}`,
  };
}

/**
 * Resolves live market open/closed state and optional 1-hour pre-open / pre-close countdown.
 * Uses Yahoo's `regularSession` when present and current (accurately capturing early closes),
 * and falls back to the standard NYSE 9:30 AM - 4:00 PM ET weekday schedule.
 */
export function getMarketSessionStatus(now: Date, market: MarketData): MarketSessionStatus {
  const nowMs = now.getTime();
  const todayNyKey = getDateKeyInTimeZone(now, MARKET_TIME_ZONE);

  const regularSession =
    market.regularSession ?? market.quotes.find((q) => q.regularSession)?.regularSession;

  if (
    regularSession &&
    Number.isFinite(regularSession.start) &&
    Number.isFinite(regularSession.end) &&
    regularSession.end > regularSession.start
  ) {
    const startMs = regularSession.start * 1000;
    const endMs = regularSession.end * 1000;
    const sessionNyKey = getDateKeyInTimeZone(new Date(startMs), MARKET_TIME_ZONE);

    if (nowMs < endMs || sessionNyKey === todayNyKey) {
      const isOpen = nowMs >= startMs && nowMs < endMs;
      const countdown = isOpen
        ? buildCountdown('closes', endMs - nowMs)
        : buildCountdown('opens', startMs - nowMs);
      return { isOpen, countdown };
    }
  }

  const todaySession = getStandardUsMarketSession(now);
  if (!todaySession) {
    return { isOpen: market.isMarketOpen, countdown: null };
  }

  const { startMs, endMs } = todaySession;
  let isOpen: boolean;
  if (nowMs >= startMs && nowMs < endMs) {
    isOpen = true;
  } else if (nowMs >= endMs && nowMs - endMs <= CLOSE_TRANSITION_GRACE_MS) {
    isOpen = false;
  } else {
    isOpen = market.isMarketOpen;
  }

  const countdown = isOpen
    ? buildCountdown('closes', endMs - nowMs)
    : buildCountdown('opens', startMs - nowMs);

  return { isOpen, countdown };
}
