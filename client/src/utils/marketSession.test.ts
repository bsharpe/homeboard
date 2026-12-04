import { describe, expect, it } from 'vitest';
import type { MarketData } from '../../../shared/types';
import {
  formatMarketCountdown,
  getMarketSessionStatus,
  isUsMarketHoliday,
  nyWallTimeToUtcMs,
} from './marketSession';

function makeMarket(overrides: Partial<MarketData> = {}): MarketData {
  return {
    fetchedAt: '2026-12-04T13:30:00.000Z',
    stale: false,
    isMarketOpen: false,
    tradingDate: '2026-12-03',
    quotes: [
      {
        symbol: 'SPY',
        price: 598.42,
        previousClose: 594.24,
        changePercent: 0.7,
        tradingDate: '2026-12-03',
        isMarketOpen: false,
      },
    ],
    ...overrides,
  };
}

describe('formatMarketCountdown', () => {
  it('formats 1 hour, minutes+seconds, and sub-minute values cleanly', () => {
    expect(formatMarketCountdown(3_600_000)).toBe('1h 00m');
    expect(formatMarketCountdown(3_599_000)).toBe('59m 59s');
    expect(formatMarketCountdown((42 * 60 + 5) * 1000)).toBe('42m 05s');
    expect(formatMarketCountdown(60_000)).toBe('1m 00s');
    expect(formatMarketCountdown(45_000)).toBe('45s');
    expect(formatMarketCountdown(250)).toBe('1s');
  });
});

describe('nyWallTimeToUtcMs', () => {
  it('handles both EST (winter) and EDT (summer) offsets accurately', () => {
    // Dec 4, 2026 is EST (UTC-5): 9:30 AM ET = 14:30 UTC
    expect(nyWallTimeToUtcMs(2026, 12, 4, 9, 30)).toBe(Date.UTC(2026, 11, 4, 14, 30));
    // July 15, 2026 is EDT (UTC-4): 4:00 PM ET = 20:00 UTC
    expect(nyWallTimeToUtcMs(2026, 7, 15, 16, 0)).toBe(Date.UTC(2026, 6, 15, 20, 0));
  });
});

describe('isUsMarketHoliday', () => {
  it('detects standard NYSE holidays and observed dates', () => {
    expect(isUsMarketHoliday(2026, 1, 1)).toBe(true); // New Year's Day (Thu)
    expect(isUsMarketHoliday(2026, 1, 19)).toBe(true); // MLK Day
    expect(isUsMarketHoliday(2026, 2, 16)).toBe(true); // Presidents' Day
    expect(isUsMarketHoliday(2026, 4, 3)).toBe(true); // Good Friday 2026
    expect(isUsMarketHoliday(2026, 5, 25)).toBe(true); // Memorial Day
    expect(isUsMarketHoliday(2026, 6, 19)).toBe(true); // Juneteenth
    expect(isUsMarketHoliday(2026, 7, 3)).toBe(true); // July 4, 2026 is Sat -> observed Fri Jul 3
    expect(isUsMarketHoliday(2026, 9, 7)).toBe(true); // Labor Day
    expect(isUsMarketHoliday(2026, 11, 26)).toBe(true); // Thanksgiving
    expect(isUsMarketHoliday(2026, 12, 25)).toBe(true); // Christmas
    expect(isUsMarketHoliday(2026, 12, 4)).toBe(false); // Regular trading Friday
  });
});

describe('getMarketSessionStatus', () => {
  it('shows "Opens in" countdown within 1 hour before regular open on a trading weekday', () => {
    const market = makeMarket({ isMarketOpen: false });

    // 8:29:59 AM ET -> outside 1hr window
    expect(getMarketSessionStatus(new Date('2026-12-04T08:29:59-05:00'), market)).toEqual({
      isOpen: false,
      countdown: null,
    });

    // 8:30:00 AM ET -> exactly 1hr before open
    const atOneHour = getMarketSessionStatus(new Date('2026-12-04T08:30:00-05:00'), market);
    expect(atOneHour.isOpen).toBe(false);
    expect(atOneHour.countdown?.kind).toBe('opens');
    expect(atOneHour.countdown?.label).toBe('Opens in 1h 00m');

    // 8:47:42 AM ET -> 42m 18s before open
    const midWindow = getMarketSessionStatus(new Date('2026-12-04T08:47:42-05:00'), market);
    expect(midWindow.isOpen).toBe(false);
    expect(midWindow.countdown?.label).toBe('Opens in 42m 18s');

    // 9:30:00 AM ET -> transitions smoothly to open even before next poll
    const atOpen = getMarketSessionStatus(new Date('2026-12-04T09:30:00-05:00'), market);
    expect(atOpen).toEqual({ isOpen: true, countdown: null });
  });

  it('shows "Closes in" countdown within 1 hour before regular close', () => {
    const market = makeMarket({ isMarketOpen: true, tradingDate: '2026-12-04' });

    // 2:59:59 PM ET -> outside 1hr window
    expect(getMarketSessionStatus(new Date('2026-12-04T14:59:59-05:00'), market)).toEqual({
      isOpen: true,
      countdown: null,
    });

    // 3:00:00 PM ET -> exactly 1hr before close
    const atOneHour = getMarketSessionStatus(new Date('2026-12-04T15:00:00-05:00'), market);
    expect(atOneHour.isOpen).toBe(true);
    expect(atOneHour.countdown?.kind).toBe('closes');
    expect(atOneHour.countdown?.label).toBe('Closes in 1h 00m');

    // 3:41:55 PM ET -> 18m 05s before close
    const midWindow = getMarketSessionStatus(new Date('2026-12-04T15:41:55-05:00'), market);
    expect(midWindow.isOpen).toBe(true);
    expect(midWindow.countdown?.label).toBe('Closes in 18m 05s');

    // 4:00:00 PM ET -> transitions smoothly to closed
    const atClose = getMarketSessionStatus(new Date('2026-12-04T16:00:00-05:00'), market);
    expect(atClose).toEqual({ isOpen: false, countdown: null });
  });

  it('uses Yahoo regularSession timestamps for early-close days', () => {
    // Black Friday 2026 (Nov 27): 9:30 AM - 1:00 PM ET
    const startSec = nyWallTimeToUtcMs(2026, 11, 27, 9, 30) / 1000;
    const endSec = nyWallTimeToUtcMs(2026, 11, 27, 13, 0) / 1000;
    const market = makeMarket({
      isMarketOpen: true,
      tradingDate: '2026-11-27',
      regularSession: { start: startSec, end: endSec },
    });

    const status = getMarketSessionStatus(new Date('2026-11-27T12:30:00-05:00'), market);
    expect(status.isOpen).toBe(true);
    expect(status.countdown?.kind).toBe('closes');
    expect(status.countdown?.label).toBe('Closes in 30m 00s');

    // Past 1:00 PM ET early close -> closed with no countdown
    expect(getMarketSessionStatus(new Date('2026-11-27T13:05:00-05:00'), market)).toEqual({
      isOpen: false,
      countdown: null,
    });
  });

  it('falls back to today when cached regularSession is from a previous day', () => {
    const prevStart = nyWallTimeToUtcMs(2026, 12, 3, 9, 30) / 1000;
    const prevEnd = nyWallTimeToUtcMs(2026, 12, 3, 16, 0) / 1000;
    const market = makeMarket({
      isMarketOpen: false,
      tradingDate: '2026-12-03',
      regularSession: { start: prevStart, end: prevEnd },
    });

    const status = getMarketSessionStatus(new Date('2026-12-04T08:45:00-05:00'), market);
    expect(status.isOpen).toBe(false);
    expect(status.countdown?.label).toBe('Opens in 45m 00s');
  });

  it('never shows a countdown on weekends or NYSE holidays', () => {
    const market = makeMarket({ isMarketOpen: false });

    // Saturday 8:45 AM ET
    expect(getMarketSessionStatus(new Date('2026-12-05T08:45:00-05:00'), market)).toEqual({
      isOpen: false,
      countdown: null,
    });

    // Thanksgiving 8:45 AM ET
    expect(getMarketSessionStatus(new Date('2026-11-26T08:45:00-05:00'), market)).toEqual({
      isOpen: false,
      countdown: null,
    });
  });
});
