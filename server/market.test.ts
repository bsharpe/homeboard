import { describe, expect, it } from 'vitest';
import { parseYahooChartQuote, type YahooChartResponse } from './market.js';

describe('parseYahooChartQuote', () => {
  it('computes intraday percent change against previous trading day close while market is open', () => {
    const raw: YahooChartResponse = {
      chart: {
        result: [
          {
            meta: {
              symbol: 'SPY',
              shortName: 'SPDR S&P 500',
              longName: 'State Street SPDR S&P 500 ETF Trust',
              regularMarketPrice: 595.5,
              regularMarketTime: Date.UTC(2026, 10, 20, 16, 30, 0) / 1000, // 11:30 AM ET
              chartPreviousClose: 580.0, // 5 days ago, should NOT be used
              currentTradingPeriod: {
                regular: {
                  start: Date.UTC(2026, 10, 20, 14, 30, 0) / 1000, // 9:30 AM ET
                  end: Date.UTC(2026, 10, 20, 21, 0, 0) / 1000,    // 4:00 PM ET
                },
              },
            },
            timestamp: [
              Date.UTC(2026, 10, 18, 14, 30, 0) / 1000,
              Date.UTC(2026, 10, 19, 14, 30, 0) / 1000,
              Date.UTC(2026, 10, 20, 16, 30, 0) / 1000,
            ],
            indicators: {
              quote: [
                {
                  close: [586.0, 590.0, 595.5],
                },
              ],
            },
          },
        ],
      },
    };

    const nowMs = Date.UTC(2026, 10, 20, 16, 35, 0);
    const quote = parseYahooChartQuote('SPY', raw, nowMs);

    expect(quote.symbol).toBe('SPY');
    expect(quote.name).toBe('State Street SPDR S&P 500 ETF Trust');
    expect(quote.price).toBe(595.5);
    expect(quote.previousClose).toBe(590.0);
    expect(quote.changePercent).toBe(0.93);
    expect(quote.tradingDate).toBe('2026-11-20');
    expect(quote.isMarketOpen).toBe(true);
    expect(quote.history).toEqual([586, 590, 595.5]);
  });

  it('shows last trading day percent change when market is closed (weekend)', () => {
    const raw: YahooChartResponse = {
      chart: {
        result: [
          {
            meta: {
              symbol: 'QQQ',
              regularMarketPrice: 502.0,
              regularMarketTime: Date.UTC(2026, 10, 20, 21, 0, 0) / 1000, // Friday 4:00 PM ET
              chartPreviousClose: 495.0,
              currentTradingPeriod: {
                regular: {
                  start: Date.UTC(2026, 10, 20, 14, 30, 0) / 1000,
                  end: Date.UTC(2026, 10, 20, 21, 0, 0) / 1000,
                },
              },
            },
            timestamp: [
              Date.UTC(2026, 10, 19, 14, 30, 0) / 1000,
              Date.UTC(2026, 10, 20, 14, 30, 0) / 1000,
            ],
            indicators: {
              quote: [
                {
                  close: [510.0, 502.0],
                },
              ],
            },
          },
        ],
      },
    };

    // Saturday afternoon
    const nowMs = Date.UTC(2026, 10, 21, 18, 0, 0);
    const quote = parseYahooChartQuote('QQQ', raw, nowMs);

    expect(quote.symbol).toBe('QQQ');
    expect(quote.price).toBe(502.0);
    expect(quote.previousClose).toBe(510.0);
    expect(quote.changePercent).toBe(-1.57);
    expect(quote.tradingDate).toBe('2026-11-20');
    expect(quote.isMarketOpen).toBe(false);
  });

  it('handles duplicate same-day timestamps and null closes gracefully', () => {
    const raw: YahooChartResponse = {
      chart: {
        result: [
          {
            meta: {
              symbol: 'SPY',
              regularMarketPrice: 600.0,
              regularMarketTime: Date.UTC(2026, 10, 20, 20, 55, 0) / 1000,
              currentTradingPeriod: {
                regular: {
                  start: Date.UTC(2026, 10, 20, 14, 30, 0) / 1000,
                  end: Date.UTC(2026, 10, 20, 21, 0, 0) / 1000,
                },
              },
            },
            timestamp: [
              Date.UTC(2026, 10, 19, 14, 30, 0) / 1000,
              Date.UTC(2026, 10, 20, 14, 30, 0) / 1000,
              Date.UTC(2026, 10, 20, 20, 55, 0) / 1000,
            ],
            indicators: {
              quote: [
                {
                  close: [594.0, null, 600.0],
                },
              ],
            },
          },
        ],
      },
    };

    const nowMs = Date.UTC(2026, 10, 20, 20, 56, 0);
    const quote = parseYahooChartQuote('SPY', raw, nowMs);

    expect(quote.previousClose).toBe(594.0);
    expect(quote.changePercent).toBe(1.01);
    expect(quote.isMarketOpen).toBe(true);
    expect(quote.history).toEqual([594, 600]);
  });

  it('appends live regularMarketPrice to history when a new trading day starts before daily bar appears', () => {
    const raw: YahooChartResponse = {
      chart: {
        result: [
          {
            meta: {
              symbol: 'AAPL',
              shortName: 'Apple Inc.',
              regularMarketPrice: 232.4,
              regularMarketTime: Date.UTC(2026, 10, 21, 15, 0, 0) / 1000,
            },
            timestamp: [
              Date.UTC(2026, 10, 19, 14, 30, 0) / 1000,
              Date.UTC(2026, 10, 20, 14, 30, 0) / 1000,
            ],
            indicators: {
              quote: [
                {
                  close: [225.123, 229.876],
                },
              ],
            },
          },
        ],
      },
    };

    const quote = parseYahooChartQuote('AAPL', raw, Date.UTC(2026, 10, 21, 15, 5, 0));

    expect(quote.name).toBe('Apple Inc.');
    expect(quote.price).toBe(232.4);
    expect(quote.previousClose).toBe(229.88);
    expect(quote.history).toEqual([225.12, 229.88, 232.4]);
  });

  it('extracts pre/regular/post trading periods and reports extended hours as open', () => {
    const preStart = Date.UTC(2026, 11, 9, 9, 0, 0) / 1000; // 4:00 AM ET
    const regStart = Date.UTC(2026, 11, 9, 14, 30, 0) / 1000; // 9:30 AM ET
    const regEnd = Date.UTC(2026, 11, 9, 21, 0, 0) / 1000; // 4:00 PM ET
    const postEnd = Date.UTC(2026, 11, 10, 1, 0, 0) / 1000; // 8:00 PM ET

    const raw: YahooChartResponse = {
      chart: {
        result: [
          {
            meta: {
              symbol: 'SPY',
              regularMarketPrice: 724.75,
              regularMarketTime: regEnd,
              currentTradingPeriod: {
                pre: { start: preStart, end: regStart },
                regular: { start: regStart, end: regEnd },
                post: { start: regEnd, end: postEnd },
              },
            },
            timestamp: [
              Date.UTC(2026, 11, 8, 14, 30, 0) / 1000,
              Date.UTC(2026, 11, 9, 14, 30, 0) / 1000,
            ],
            indicators: { quote: [{ close: [724.36, 724.75] }] },
          },
        ],
      },
    };

    // 7:26 PM ET (after-hours)
    const quote = parseYahooChartQuote('SPY', raw, Date.UTC(2026, 11, 10, 0, 26, 0));

    expect(quote.isMarketOpen).toBe(true);
    expect(quote.preSession).toEqual({ start: preStart, end: regStart });
    expect(quote.regularSession).toEqual({ start: regStart, end: regEnd });
    expect(quote.postSession).toEqual({ start: regEnd, end: postEnd });
  });

  it('computes 24h change in UTC and marks crypto quotes as 24/7 open', () => {
    const raw: YahooChartResponse = {
      chart: {
        result: [
          {
            meta: {
              symbol: 'BTC-USD',
              shortName: 'Bitcoin USD',
              longName: 'Bitcoin USD',
              instrumentType: 'CRYPTOCURRENCY',
              timezone: 'UTC',
              exchangeTimezoneName: 'UTC',
              regularMarketPrice: 45132.49,
              regularMarketTime: Date.UTC(2026, 11, 21, 15, 2, 35) / 1000,
              regularMarketChangePercent: -2.62,
              fulldayChange: -1214.223,
              fulldayChangePercent: -2.62,
              currentTradingPeriod: {
                pre: {
                  start: Date.UTC(2026, 11, 21, 0, 0, 0) / 1000,
                  end: Date.UTC(2026, 11, 21, 0, 0, 0) / 1000,
                },
                regular: {
                  start: Date.UTC(2026, 11, 21, 0, 0, 0) / 1000,
                  end: Date.UTC(2026, 11, 21, 23, 59, 0) / 1000,
                },
                post: {
                  start: Date.UTC(2026, 11, 21, 23, 59, 0) / 1000,
                  end: Date.UTC(2026, 11, 21, 23, 59, 0) / 1000,
                },
              },
            },
            timestamp: [
              Date.UTC(2026, 11, 19, 0, 0, 0) / 1000,
              Date.UTC(2026, 11, 20, 0, 0, 0) / 1000,
              Date.UTC(2026, 11, 21, 0, 0, 0) / 1000,
            ],
            indicators: {
              quote: [
                {
                  close: [47046.84, 46406.33, 45132.49],
                },
              ],
            },
          },
        ],
      },
    };

    // Even during the 23:59-00:00 UTC rollover, crypto is 24/7 open
    const quote = parseYahooChartQuote('BTC-USD', raw, Date.UTC(2026, 11, 21, 23, 59, 30));

    expect(quote.symbol).toBe('BTC-USD');
    expect(quote.instrumentType).toBe('CRYPTOCURRENCY');
    expect(quote.price).toBe(45132.49);
    expect(quote.previousClose).toBe(46346.71);
    expect(quote.changePercent).toBe(-2.62);
    expect(quote.tradingDate).toBe('2026-12-21');
    expect(quote.isMarketOpen).toBe(true);
    expect(quote.preSession).toBeUndefined();
    expect(quote.regularSession).toBeUndefined();
    expect(quote.postSession).toBeUndefined();
    expect(quote.history).toEqual([47046.84, 46406.33, 45132.49]);
  });

  it('derives crypto previousClose from regularMarketChangePercent when fulldayChange is absent', () => {
    const raw: YahooChartResponse = {
      chart: {
        result: [
          {
            meta: {
              symbol: 'ETH-USD',
              instrumentType: 'CRYPTOCURRENCY',
              timezone: 'UTC',
              exchangeTimezoneName: 'UTC',
              regularMarketPrice: 2500,
              regularMarketTime: Date.UTC(2026, 11, 21, 15, 0, 0) / 1000,
              regularMarketChangePercent: 2.5,
            },
            timestamp: [
              Date.UTC(2026, 11, 20, 0, 0, 0) / 1000,
              Date.UTC(2026, 11, 21, 0, 0, 0) / 1000,
            ],
            indicators: { quote: [{ close: [2450, 2500] }] },
          },
        ],
      },
    };

    const quote = parseYahooChartQuote('ETH-USD', raw, Date.UTC(2026, 11, 21, 15, 0, 0));
    expect(quote.changePercent).toBe(2.5);
    expect(quote.previousClose).toBe(2439.02);
    expect(quote.isMarketOpen).toBe(true);
  });
});
