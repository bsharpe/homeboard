import type { MarketData, MarketQuote, MarketTradingSession } from '../../../shared/types';
import { getDateKeyInTimeZone } from './date';

export const MARKET_TIME_ZONE = 'America/New_York';
export const COUNTDOWN_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const DAILY_PAUSE_MAX_MS = 60 * 60 * 1000; // 8:00 PM - 9:00 PM ET maintenance pause
const EARLY_CLOSE_AFTER_HOURS_MS = 4 * 60 * 60 * 1000; // 1:00 PM -> 5:00 PM ET

export type MarketSessionPhase =
  | '24x7'
  | 'overnight'
  | 'pre'
  | 'regular'
  | 'post'
  | 'pause'
  | 'closed';

/** Returns true if a quote represents a 24/7 cryptocurrency pair. */
export function isCryptoQuote(
  quote: Pick<MarketQuote, 'symbol' | 'instrumentType'>
): boolean {
  if (quote.instrumentType) {
    return quote.instrumentType.toUpperCase() === 'CRYPTOCURRENCY';
  }
  return /^[A-Z0-9]+-(USD|USDT|USDC|EUR|GBP|BTC|ETH)$/i.test(quote.symbol);
}

export interface MarketCountdown {
  kind: 'opens' | 'closes';
  remainingMs: number;
  label: string;
}

export interface MarketSessionStatus {
  phase: MarketSessionPhase;
  isOpen: boolean;
  isExtended: boolean;
  countdown: MarketCountdown | null;
}

export interface MarketDaySchedule {
  tradingDateKey: string;
  overnightStartMs: number;
  preStartMs: number;
  regularStartMs: number;
  regularEndMs: number;
  postEndMs: number;
}

interface NyDate {
  year: number;
  month: number;
  day: number;
}

interface YahooSessionPeriods {
  preSession?: MarketTradingSession;
  regularSession?: MarketTradingSession;
  postSession?: MarketTradingSession;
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

function getNyWallParts(date: Date): NyDate & {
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

function addCalendarDays(date: NyDate, deltaDays: number): NyDate {
  const d = new Date(Date.UTC(date.year, date.month - 1, date.day + deltaDays));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

function formatNyDateKey({ year, month, day }: NyDate): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function getDayOfWeek(year: number, month: number, day: number): number {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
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
  const dow = getDayOfWeek(year, holidayMonth, holidayDay);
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

/** Returns true if the given NY calendar date is a standard NYSE/Nasdaq full-day holiday. */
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

/** Returns true if the given NY calendar date is a weekday US equity trading day. */
export function isUsTradingDay(year: number, month: number, day: number): boolean {
  const dow = getDayOfWeek(year, month, day);
  if (dow === 0 || dow === 6) return false;
  return !isUsMarketHoliday(year, month, day);
}

/**
 * Returns true if the given NY calendar date is a standard NYSE/Nasdaq early-close day
 * (1:00 PM ET regular close, 5:00 PM ET after-hours close):
 * - Day before Independence Day (July 3 when Mon-Thu)
 * - Day after Thanksgiving (Black Friday)
 * - Christmas Eve (Dec 24 when Mon-Thu)
 */
export function isUsEarlyCloseDay(year: number, month: number, day: number): boolean {
  if (!isUsTradingDay(year, month, day)) return false;
  const dow = getDayOfWeek(year, month, day);

  // Day after Thanksgiving (Friday following 4th Thursday in Nov)
  if (month === 11 && day === getNthWeekdayOfMonth(year, 11, 4, 4) + 1) return true;
  // July 3 early close when Mon-Thu (when Fri, July 4 is Sat -> Fri is full holiday)
  if (month === 7 && day === 3 && dow >= 1 && dow <= 4) return true;
  // Christmas Eve early close when Mon-Thu (when Fri, Dec 25 is Sat -> Fri is full holiday)
  if (month === 12 && day === 24 && dow >= 1 && dow <= 4) return true;

  return false;
}

function isValidSession(session?: MarketTradingSession): session is MarketTradingSession {
  return (
    session !== undefined &&
    Number.isFinite(session.start) &&
    Number.isFinite(session.end) &&
    session.end > session.start
  );
}

function sessionMatchesDateKey(session: MarketTradingSession, dateKey: string): boolean {
  return getDateKeyInTimeZone(new Date(session.start * 1000), MARKET_TIME_ZONE) === dateKey;
}

/**
 * Returns the full 23/5 trading schedule for a given NY trading date (Monday-Friday, non-holiday):
 * - Overnight:   9:00 PM ET (prior evening) -> 4:00 AM ET
 * - Pre-Market:  4:00 AM ET -> 9:30 AM ET
 * - Regular:     9:30 AM ET -> 4:00 PM ET (1:00 PM ET on early-close days)
 * - After-Hours: 4:00 PM ET -> 8:00 PM ET (1:00 PM -> 5:00 PM ET on early-close days)
 *
 * Yahoo Finance `currentTradingPeriod` timestamps override pre/regular/post when matching this date.
 */
export function getUsTradingDaySchedule(
  year: number,
  month: number,
  day: number,
  yahoo?: YahooSessionPeriods
): MarketDaySchedule | null {
  if (!isUsTradingDay(year, month, day)) return null;

  const dateKey = formatNyDateKey({ year, month, day });
  const prev = addCalendarDays({ year, month, day }, -1);
  const earlyClose = isUsEarlyCloseDay(year, month, day);

  const overnightStartMs = nyWallTimeToUtcMs(prev.year, prev.month, prev.day, 21, 0);
  let preStartMs = nyWallTimeToUtcMs(year, month, day, 4, 0);
  let regularStartMs = nyWallTimeToUtcMs(year, month, day, 9, 30);
  const standardRegularEndMs = nyWallTimeToUtcMs(year, month, day, 16, 0);
  let regularEndMs = nyWallTimeToUtcMs(year, month, day, earlyClose ? 13 : 16, 0);
  let postEndMs = nyWallTimeToUtcMs(year, month, day, earlyClose ? 17 : 20, 0);

  const yRegular = yahoo?.regularSession;
  if (isValidSession(yRegular) && sessionMatchesDateKey(yRegular, dateKey)) {
    const startMs = yRegular.start * 1000;
    const endMs = yRegular.end * 1000;
    if (startMs > overnightStartMs && endMs > startMs) {
      regularStartMs = startMs;
      regularEndMs = endMs;
      if (regularEndMs < standardRegularEndMs) {
        postEndMs = regularEndMs + EARLY_CLOSE_AFTER_HOURS_MS;
      }
    }
  }

  const yPre = yahoo?.preSession;
  if (isValidSession(yPre) && sessionMatchesDateKey(yPre, dateKey)) {
    const startMs = yPre.start * 1000;
    if (startMs > overnightStartMs && startMs < regularStartMs) {
      preStartMs = startMs;
    }
  }

  const yPost = yahoo?.postSession;
  if (isValidSession(yPost) && sessionMatchesDateKey(yPost, dateKey)) {
    const endMs = yPost.end * 1000;
    if (endMs >= regularEndMs) {
      postEndMs = endMs;
    }
  }

  return {
    tradingDateKey: dateKey,
    overnightStartMs,
    preStartMs,
    regularStartMs,
    regularEndMs,
    postEndMs,
  };
}

/** Returns today's standard US regular trading session (9:30 AM - 4:00 PM / 1:00 PM ET) in UTC ms, or null on weekends/holidays. */
export function getStandardUsMarketSession(now: Date): { startMs: number; endMs: number } | null {
  const { year, month, day } = getNyWallParts(now);
  const schedule = getUsTradingDaySchedule(year, month, day);
  if (!schedule) return null;
  return {
    startMs: schedule.regularStartMs,
    endMs: schedule.regularEndMs,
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

function buildCountdown(
  kind: 'opens' | 'closes',
  remainingMs: number,
  prefix: string
): MarketCountdown | null {
  if (remainingMs <= 0 || remainingMs > COUNTDOWN_WINDOW_MS) return null;
  return {
    kind,
    remainingMs,
    label: `${prefix} ${formatMarketCountdown(remainingMs)}`,
  };
}

function extractYahooSessions(market?: MarketData | null): YahooSessionPeriods {
  if (!market) return {};
  return {
    preSession: market.preSession ?? market.quotes.find((q) => q.preSession)?.preSession,
    regularSession:
      market.regularSession ?? market.quotes.find((q) => q.regularSession)?.regularSession,
    postSession: market.postSession ?? market.quotes.find((q) => q.postSession)?.postSession,
  };
}

/**
 * Resolves live US equity market session status (23/5 trading schedule) and optional 1-hour countdown.
 *
 * Schedule (America/New_York):
 * - Trading week runs Sunday 9:00 PM ET through Friday 8:00 PM ET (excluding NYSE/Nasdaq holidays).
 * - Overnight:   9:00 PM - 4:00 AM ET (Sun-Thu nights preceding a trading day)
 * - Pre-Market:  4:00 AM - 9:30 AM ET
 * - Regular:     9:30 AM - 4:00 PM ET (1:00 PM ET on early-close days)
 * - After-Hours: 4:00 PM - 8:00 PM ET (1:00 PM - 5:00 PM ET on early-close days)
 * - Daily Pause: 8:00 PM - 9:00 PM ET (Mon-Thu nights before a trading day)
 */
export function getMarketSessionStatus(now: Date, market?: MarketData | null): MarketSessionStatus {
  if (market && market.quotes.length > 0 && market.quotes.every(isCryptoQuote)) {
    return {
      phase: '24x7',
      isOpen: true,
      isExtended: false,
      countdown: null,
    };
  }

  const nowMs = now.getTime();
  const nyToday = getNyWallParts(now);
  const nyTomorrow = addCalendarDays(nyToday, 1);
  const yahoo = extractYahooSessions(market);

  const todaySchedule = getUsTradingDaySchedule(nyToday.year, nyToday.month, nyToday.day, yahoo);
  if (todaySchedule && nowMs >= todaySchedule.overnightStartMs && nowMs < todaySchedule.postEndMs) {
    if (nowMs < todaySchedule.preStartMs) {
      return { phase: 'overnight', isOpen: true, isExtended: true, countdown: null };
    }
    if (nowMs < todaySchedule.regularStartMs) {
      return {
        phase: 'pre',
        isOpen: true,
        isExtended: true,
        countdown: buildCountdown('opens', todaySchedule.regularStartMs - nowMs, 'Regular opens in'),
      };
    }
    if (nowMs < todaySchedule.regularEndMs) {
      return {
        phase: 'regular',
        isOpen: true,
        isExtended: false,
        countdown: buildCountdown('closes', todaySchedule.regularEndMs - nowMs, 'Regular closes in'),
      };
    }
    return {
      phase: 'post',
      isOpen: true,
      isExtended: true,
      countdown: buildCountdown('closes', todaySchedule.postEndMs - nowMs, 'Closes in'),
    };
  }

  const tomorrowSchedule = getUsTradingDaySchedule(
    nyTomorrow.year,
    nyTomorrow.month,
    nyTomorrow.day,
    yahoo
  );
  if (
    tomorrowSchedule &&
    nowMs >= tomorrowSchedule.overnightStartMs &&
    nowMs < tomorrowSchedule.postEndMs
  ) {
    return { phase: 'overnight', isOpen: true, isExtended: true, countdown: null };
  }

  // Market is closed (either 8:00-9:00 PM ET daily maintenance pause, weekend, or holiday).
  let nextOpenMs: number | null = null;
  for (let delta = 1; delta <= 7; delta++) {
    const candidate = addCalendarDays(nyToday, delta);
    const schedule = getUsTradingDaySchedule(candidate.year, candidate.month, candidate.day, yahoo);
    if (schedule && schedule.overnightStartMs > nowMs) {
      nextOpenMs = schedule.overnightStartMs;
      break;
    }
  }

  const isDailyPause =
    todaySchedule !== null &&
    nowMs >= todaySchedule.postEndMs &&
    tomorrowSchedule !== null &&
    nowMs < tomorrowSchedule.overnightStartMs &&
    tomorrowSchedule.overnightStartMs - todaySchedule.postEndMs <= DAILY_PAUSE_MAX_MS;

  const countdown =
    nextOpenMs !== null ? buildCountdown('opens', nextOpenMs - nowMs, 'Opens in') : null;

  return {
    phase: isDailyPause ? 'pause' : 'closed',
    isOpen: false,
    isExtended: false,
    countdown,
  };
}
