import { describe, expect, it } from 'vitest';
import type { MarketData } from '../../../shared/types';
import {
  formatMarketCountdown,
  getMarketSessionStatus,
  isUsEarlyCloseDay,
  isUsMarketHoliday,
  nyWallTimeToUtcMs,
} from './marketSession';

function makeMarket(overrides: Partial<MarketData> = {}): MarketData {
  return {
    fetchedAt: '2026-12-09T13:30:00.000Z',
    stale: false,
    isMarketOpen: false,
    tradingDate: '2026-12-08',
    quotes: [
      {
        symbol: 'SPY',
        price: 724.75,
        previousClose: 724.36,
        changePercent: 0.05,
        tradingDate: '2026-12-08',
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
    // Dec 9, 2026 is EST (UTC-5): 9:30 AM ET = 14:30 UTC
    expect(nyWallTimeToUtcMs(2026, 12, 9, 9, 30)).toBe(Date.UTC(2026, 11, 9, 14, 30));
    // July 15, 2026 is EDT (UTC-4): 4:00 PM ET = 20:00 UTC
    expect(nyWallTimeToUtcMs(2026, 7, 15, 16, 0)).toBe(Date.UTC(2026, 6, 15, 20, 0));
  });
});

describe('isUsMarketHoliday & isUsEarlyCloseDay', () => {
  it('detects standard NYSE/Nasdaq full-day holidays and observed dates', () => {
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
    expect(isUsMarketHoliday(2026, 12, 9)).toBe(false); // Regular trading Wednesday
  });

  it('detects standard NYSE/Nasdaq early-close days', () => {
    expect(isUsEarlyCloseDay(2026, 11, 27)).toBe(true); // Black Friday 2026
    expect(isUsEarlyCloseDay(2026, 12, 24)).toBe(true); // Christmas Eve 2026 (Thu)
    expect(isUsEarlyCloseDay(2026, 7, 3)).toBe(false); // Observed full holiday in 2026
    expect(isUsEarlyCloseDay(2025, 7, 3)).toBe(true); // Thu July 3, 2025 early close
    expect(isUsEarlyCloseDay(2026, 12, 9)).toBe(false);
  });
});

describe('getMarketSessionStatus (23/5 trading schedule)', () => {
  it('tracks the full Monday-Thursday 23/5 daily cycle including the 8-9 PM ET pause', () => {
    const market = makeMarket({ tradingDate: '2026-12-09' });

    // Wed 2:30 AM ET -> Overnight session (open, extended, no countdown)
    expect(getMarketSessionStatus(new Date('2026-12-09T02:30:00-05:00'), market)).toEqual({
      phase: 'overnight',
      isOpen: true,
      isExtended: true,
      countdown: null,
    });

    // Wed 4:00 AM ET -> Pre-Market starts
    expect(getMarketSessionStatus(new Date('2026-12-09T04:00:00-05:00'), market)).toEqual({
      phase: 'pre',
      isOpen: true,
      isExtended: true,
      countdown: null,
    });

    // Wed 8:29:59 AM ET -> Pre-Market, outside 1h regular open window
    expect(getMarketSessionStatus(new Date('2026-12-09T08:29:59-05:00'), market)).toEqual({
      phase: 'pre',
      isOpen: true,
      isExtended: true,
      countdown: null,
    });

    // Wed 8:47:42 AM ET -> Pre-Market, 42m 18s until regular open
    const preWindow = getMarketSessionStatus(new Date('2026-12-09T08:47:42-05:00'), market);
    expect(preWindow.phase).toBe('pre');
    expect(preWindow.isOpen).toBe(true);
    expect(preWindow.isExtended).toBe(true);
    expect(preWindow.countdown?.kind).toBe('opens');
    expect(preWindow.countdown?.label).toBe('Regular opens in 42m 18s');

    // Wed 9:30:00 AM ET -> Regular hours open
    expect(getMarketSessionStatus(new Date('2026-12-09T09:30:00-05:00'), market)).toEqual({
      phase: 'regular',
      isOpen: true,
      isExtended: false,
      countdown: null,
    });

    // Wed 3:41:55 PM ET -> Regular hours, 18m 05s until regular close
    const regCloseWindow = getMarketSessionStatus(new Date('2026-12-09T15:41:55-05:00'), market);
    expect(regCloseWindow.phase).toBe('regular');
    expect(regCloseWindow.isOpen).toBe(true);
    expect(regCloseWindow.isExtended).toBe(false);
    expect(regCloseWindow.countdown?.kind).toBe('closes');
    expect(regCloseWindow.countdown?.label).toBe('Regular closes in 18m 05s');

    // Wed 4:00:00 PM ET -> After-Hours starts
    expect(getMarketSessionStatus(new Date('2026-12-09T16:00:00-05:00'), market)).toEqual({
      phase: 'post',
      isOpen: true,
      isExtended: true,
      countdown: null,
    });

    // Wed 7:26:00 PM ET -> After-Hours, 34m until 8:00 PM ET daily close/pause
    const postWindow = getMarketSessionStatus(new Date('2026-12-09T19:26:00-05:00'), market);
    expect(postWindow.phase).toBe('post');
    expect(postWindow.isOpen).toBe(true);
    expect(postWindow.isExtended).toBe(true);
    expect(postWindow.countdown?.kind).toBe('closes');
    expect(postWindow.countdown?.label).toBe('Closes in 34m 00s');

    // Wed 8:00:00 PM ET -> Daily maintenance pause (8-9 PM ET), 1h until 9 PM overnight open
    const pauseStart = getMarketSessionStatus(new Date('2026-12-09T20:00:00-05:00'), market);
    expect(pauseStart.phase).toBe('pause');
    expect(pauseStart.isOpen).toBe(false);
    expect(pauseStart.isExtended).toBe(false);
    expect(pauseStart.countdown?.kind).toBe('opens');
    expect(pauseStart.countdown?.label).toBe('Opens in 1h 00m');

    // Wed 8:45:00 PM ET -> Daily pause, 15m until 9 PM overnight open
    const pauseMid = getMarketSessionStatus(new Date('2026-12-09T20:45:00-05:00'), market);
    expect(pauseMid.phase).toBe('pause');
    expect(pauseMid.isOpen).toBe(false);
    expect(pauseMid.countdown?.label).toBe('Opens in 15m 00s');

    // Wed 9:00:00 PM ET -> Overnight session for Thursday begins
    expect(getMarketSessionStatus(new Date('2026-12-09T21:00:00-05:00'), market)).toEqual({
      phase: 'overnight',
      isOpen: true,
      isExtended: true,
      countdown: null,
    });
  });

  it('closes Friday at 8:00 PM ET and reopens Sunday at 9:00 PM ET with a 1-hour countdown', () => {
    const market = makeMarket({ tradingDate: '2026-12-11' });

    // Fri 7:30 PM ET -> After-Hours closing in 30m
    const friLate = getMarketSessionStatus(new Date('2026-12-11T19:30:00-05:00'), market);
    expect(friLate.phase).toBe('post');
    expect(friLate.isOpen).toBe(true);
    expect(friLate.countdown?.label).toBe('Closes in 30m 00s');

    // Fri 8:00 PM ET -> Weekend closure (NOT daily pause, no countdown)
    expect(getMarketSessionStatus(new Date('2026-12-11T20:00:00-05:00'), market)).toEqual({
      phase: 'closed',
      isOpen: false,
      isExtended: false,
      countdown: null,
    });

    // Saturday 11:00 AM ET -> Closed
    expect(getMarketSessionStatus(new Date('2026-12-12T11:00:00-05:00'), market)).toEqual({
      phase: 'closed',
      isOpen: false,
      isExtended: false,
      countdown: null,
    });

    // Sunday 7:59:59 PM ET -> Closed, just outside 1-hour pre-open countdown
    expect(getMarketSessionStatus(new Date('2026-12-13T19:59:59-05:00'), market)).toEqual({
      phase: 'closed',
      isOpen: false,
      isExtended: false,
      countdown: null,
    });

    // Sunday 8:15:00 PM ET -> Closed, 45m until Sunday 9:00 PM ET weekly open
    const sunPreOpen = getMarketSessionStatus(new Date('2026-12-13T20:15:00-05:00'), market);
    expect(sunPreOpen.phase).toBe('closed');
    expect(sunPreOpen.isOpen).toBe(false);
    expect(sunPreOpen.countdown?.kind).toBe('opens');
    expect(sunPreOpen.countdown?.label).toBe('Opens in 45m 00s');

    // Sunday 9:00:00 PM ET -> Overnight session opens for Monday
    expect(getMarketSessionStatus(new Date('2026-12-13T21:00:00-05:00'), market)).toEqual({
      phase: 'overnight',
      isOpen: true,
      isExtended: true,
      countdown: null,
    });
  });

  it('skips overnight sessions on holiday eves and resumes at 9:00 PM ET on holiday evenings before trading days', () => {
    const market = makeMarket();

    // Wednesday before Thanksgiving (Nov 25, 2026) at 8:30 PM ET & 9:30 PM ET -> Closed (no overnight)
    expect(getMarketSessionStatus(new Date('2026-11-25T20:30:00-05:00'), market)).toEqual({
      phase: 'closed',
      isOpen: false,
      isExtended: false,
      countdown: null,
    });
    expect(getMarketSessionStatus(new Date('2026-11-25T21:30:00-05:00'), market)).toEqual({
      phase: 'closed',
      isOpen: false,
      isExtended: false,
      countdown: null,
    });

    // Thanksgiving Day (Thu Nov 26, 2026) at 10:00 AM ET -> Closed
    expect(getMarketSessionStatus(new Date('2026-11-26T10:00:00-05:00'), market)).toEqual({
      phase: 'closed',
      isOpen: false,
      isExtended: false,
      countdown: null,
    });

    // Thanksgiving evening at 8:30 PM ET -> 30m until 9:00 PM ET overnight open for Black Friday
    const thxEvening = getMarketSessionStatus(new Date('2026-11-26T20:30:00-05:00'), market);
    expect(thxEvening.phase).toBe('closed');
    expect(thxEvening.isOpen).toBe(false);
    expect(thxEvening.countdown?.label).toBe('Opens in 30m 00s');

    // Thanksgiving evening at 9:00 PM ET -> Overnight opens for Black Friday
    expect(getMarketSessionStatus(new Date('2026-11-26T21:00:00-05:00'), market)).toEqual({
      phase: 'overnight',
      isOpen: true,
      isExtended: true,
      countdown: null,
    });

    // Sunday evening before MLK Day (Jan 18, 2026) at 9:30 PM ET -> Closed (Mon Jan 19 is holiday)
    expect(getMarketSessionStatus(new Date('2026-01-18T21:30:00-05:00'), market)).toEqual({
      phase: 'closed',
      isOpen: false,
      isExtended: false,
      countdown: null,
    });

    // MLK Day evening (Mon Jan 19, 2026) at 9:00 PM ET -> Overnight opens for Tuesday
    expect(getMarketSessionStatus(new Date('2026-01-19T21:00:00-05:00'), market)).toEqual({
      phase: 'overnight',
      isOpen: true,
      isExtended: true,
      countdown: null,
    });
  });

  it('handles early-close days (1:00 PM ET regular close, 5:00 PM ET extended close)', () => {
    // Black Friday 2026 (Nov 27): 9:30 AM - 1:00 PM ET regular, 1:00 PM - 5:00 PM ET after-hours
    const startSec = nyWallTimeToUtcMs(2026, 11, 27, 9, 30) / 1000;
    const endSec = nyWallTimeToUtcMs(2026, 11, 27, 13, 0) / 1000;
    const postEndSec = nyWallTimeToUtcMs(2026, 11, 27, 17, 0) / 1000;
    const market = makeMarket({
      isMarketOpen: true,
      tradingDate: '2026-11-27',
      regularSession: { start: startSec, end: endSec },
      postSession: { start: endSec, end: postEndSec },
    });

    // 12:30 PM ET -> Regular, 30m until 1:00 PM early close
    const beforeRegClose = getMarketSessionStatus(new Date('2026-11-27T12:30:00-05:00'), market);
    expect(beforeRegClose.phase).toBe('regular');
    expect(beforeRegClose.isOpen).toBe(true);
    expect(beforeRegClose.countdown?.label).toBe('Regular closes in 30m 00s');

    // 1:05 PM ET -> After-Hours (1:00 PM - 5:00 PM ET)
    expect(getMarketSessionStatus(new Date('2026-11-27T13:05:00-05:00'), market)).toEqual({
      phase: 'post',
      isOpen: true,
      isExtended: true,
      countdown: null,
    });

    // 4:30 PM ET -> After-Hours, 30m until 5:00 PM extended close
    const beforePostClose = getMarketSessionStatus(new Date('2026-11-27T16:30:00-05:00'), market);
    expect(beforePostClose.phase).toBe('post');
    expect(beforePostClose.isOpen).toBe(true);
    expect(beforePostClose.countdown?.label).toBe('Closes in 30m 00s');

    // 5:00 PM ET -> Closed for the weekend
    expect(getMarketSessionStatus(new Date('2026-11-27T17:00:00-05:00'), market)).toEqual({
      phase: 'closed',
      isOpen: false,
      isExtended: false,
      countdown: null,
    });
  });

  it('handles Christmas Eve early close followed by Christmas holiday with no overnight session', () => {
    const market = makeMarket({ tradingDate: '2026-12-24' });

    // Thu Dec 24, 2026 at 4:45 PM ET -> After-Hours closing in 15m
    const eveLate = getMarketSessionStatus(new Date('2026-12-24T16:45:00-05:00'), market);
    expect(eveLate.phase).toBe('post');
    expect(eveLate.countdown?.label).toBe('Closes in 15m 00s');

    // Thu Dec 24, 2026 at 5:00 PM ET & 9:30 PM ET -> Closed (Fri Dec 25 is Christmas)
    expect(getMarketSessionStatus(new Date('2026-12-24T17:00:00-05:00'), market)).toEqual({
      phase: 'closed',
      isOpen: false,
      isExtended: false,
      countdown: null,
    });
    expect(getMarketSessionStatus(new Date('2026-12-24T21:30:00-05:00'), market)).toEqual({
      phase: 'closed',
      isOpen: false,
      isExtended: false,
      countdown: null,
    });
  });

  it('ignores stale cached Yahoo sessions from a previous day', () => {
    const prevStart = nyWallTimeToUtcMs(2026, 12, 8, 9, 30) / 1000;
    const prevEnd = nyWallTimeToUtcMs(2026, 12, 8, 16, 0) / 1000;
    const market = makeMarket({
      isMarketOpen: false,
      tradingDate: '2026-12-08',
      regularSession: { start: prevStart, end: prevEnd },
    });

    const status = getMarketSessionStatus(new Date('2026-12-09T08:45:00-05:00'), market);
    expect(status.phase).toBe('pre');
    expect(status.isOpen).toBe(true);
    expect(status.isExtended).toBe(true);
    expect(status.countdown?.label).toBe('Regular opens in 45m 00s');
  });

  it('reports 24/7 live status when all quotes are cryptocurrencies', () => {
    const cryptoMarket = makeMarket({
      isMarketOpen: true,
      quotes: [
        {
          symbol: 'BTC-USD',
          instrumentType: 'CRYPTOCURRENCY',
          price: 45132.49,
          previousClose: 46346.71,
          changePercent: -2.62,
          tradingDate: '2026-12-21',
          isMarketOpen: true,
        },
      ],
    });

    // Saturday afternoon — equities are closed, crypto is still live 24/7
    expect(getMarketSessionStatus(new Date('2026-12-12T15:00:00-05:00'), cryptoMarket)).toEqual({
      phase: '24x7',
      isOpen: true,
      isExtended: false,
      countdown: null,
    });
  });

  it('keeps US equity session status when crypto and equity quotes are mixed', () => {
    const mixedMarket = makeMarket({
      isMarketOpen: true,
      quotes: [
        {
          symbol: 'SPY',
          price: 724.75,
          previousClose: 724.36,
          changePercent: 0.05,
          tradingDate: '2026-12-11',
          isMarketOpen: false,
        },
        {
          symbol: 'BTC-USD',
          instrumentType: 'CRYPTOCURRENCY',
          price: 45132.49,
          previousClose: 46346.71,
          changePercent: -2.62,
          tradingDate: '2026-12-12',
          isMarketOpen: true,
        },
      ],
    });

    expect(getMarketSessionStatus(new Date('2026-12-12T15:00:00-05:00'), mixedMarket)).toEqual({
      phase: 'closed',
      isOpen: false,
      isExtended: false,
      countdown: null,
    });
  });
});
