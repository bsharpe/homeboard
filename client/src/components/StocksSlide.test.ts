import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildSparklinePaths, StocksSlide } from './StocksSlide';

describe('buildSparklinePaths', () => {
  it('returns null when fewer than 2 valid data points exist', () => {
    expect(buildSparklinePaths([])).toBeNull();
    expect(buildSparklinePaths([100])).toBeNull();
    expect(buildSparklinePaths([Number.NaN, 100, Number.POSITIVE_INFINITY])).toBeNull();
  });

  it('generates line and closed area SVG paths spanning the chart bounds', () => {
    const result = buildSparklinePaths([100, 150, 125], 220, 96);
    expect(result).not.toBeNull();
    expect(result!.linePath).toBe('M 2 84 L 110 5 L 218 44.5');
    expect(result!.areaPath).toBe('M 2 84 L 110 5 L 218 44.5 L 218 96 L 2 96 Z');
  });

  it('centers flat series vertically without dividing by zero', () => {
    const result = buildSparklinePaths([50, 50, 50], 220, 96);
    expect(result).not.toBeNull();
    expect(result!.linePath).toBe('M 2 44.5 L 110 44.5 L 218 44.5');
  });
});

describe('StocksSlide layout', () => {
  it('renders dollar change below price and percent change in its own block', () => {
    const html = renderToStaticMarkup(
      createElement(StocksSlide, {
        now: new Date('2026-12-09T11:45:00-07:00'),
        timezone: 'America/Denver',
        market: {
          fetchedAt: '2026-12-09T11:44:00-07:00',
          stale: false,
          isMarketOpen: true,
          tradingDate: '2026-12-09',
          quotes: [
            {
              symbol: 'SPY',
              name: 'SPDR S&P 500 ETF Trust',
              price: 598.42,
              previousClose: 594.24,
              changePercent: 0.7,
              tradingDate: '2026-12-09',
              isMarketOpen: true,
              history: [590, 594.24, 598.42],
            },
          ],
        },
      })
    );

    expect(html).toContain('<div class="stock-card-price">$598.42</div>');
    expect(html).toContain('<span>+$4.18</span>');
    expect(html).not.toContain('(+$0.70%)');
    expect(html).not.toContain('(+0.70%)');
    expect(html).toContain('<div class="stock-card-percent stock-change-up">+0.70%</div>');
  });

  it('renders Pre-Market status and Regular opens in countdown within 1 hour before 9:30 AM ET', () => {
    const html = renderToStaticMarkup(
      createElement(StocksSlide, {
        now: new Date('2026-12-09T08:47:42-05:00'),
        timezone: 'America/Denver',
        market: {
          fetchedAt: '2026-12-09T08:45:00-05:00',
          stale: false,
          isMarketOpen: true,
          tradingDate: '2026-12-08',
          quotes: [
            {
              symbol: 'SPY',
              price: 598.42,
              previousClose: 594.24,
              changePercent: 0.7,
              tradingDate: '2026-12-08',
              isMarketOpen: true,
            },
          ],
        },
      })
    );

    expect(html).toContain('stocks-status-pill is-extended');
    expect(html).toContain('Market Open · Pre-Market');
    expect(html).toContain('stocks-countdown-opens');
    expect(html).toContain('Regular opens in 42m 18s');
  });

  it('renders Regular closes in countdown within 1 hour before 4:00 PM ET', () => {
    const html = renderToStaticMarkup(
      createElement(StocksSlide, {
        now: new Date('2026-12-09T15:18:15-05:00'),
        timezone: 'America/Denver',
        market: {
          fetchedAt: '2026-12-09T15:15:00-05:00',
          stale: false,
          isMarketOpen: true,
          tradingDate: '2026-12-09',
          quotes: [
            {
              symbol: 'SPY',
              price: 598.42,
              previousClose: 594.24,
              changePercent: 0.7,
              tradingDate: '2026-12-09',
              isMarketOpen: true,
            },
          ],
        },
      })
    );

    expect(html).toContain('stocks-status-pill is-live');
    expect(html).toContain('Market Open · Live');
    expect(html).toContain('stocks-countdown-closes');
    expect(html).toContain('Regular closes in 41m 45s');
  });

  it('renders After-Hours, Daily Pause, Overnight, and Weekend Closed states accurately', () => {
    const baseMarket = {
      fetchedAt: '2026-12-09T19:25:00-05:00',
      stale: false,
      isMarketOpen: true,
      tradingDate: '2026-12-09',
      quotes: [
        {
          symbol: 'SPY',
          price: 724.75,
          previousClose: 724.36,
          changePercent: 0.05,
          tradingDate: '2026-12-09',
          isMarketOpen: true,
        },
      ],
    };

    // Wed 7:26 PM ET -> After-Hours closing in 34m
    const afterHoursHtml = renderToStaticMarkup(
      createElement(StocksSlide, {
        now: new Date('2026-12-09T19:26:00-05:00'),
        timezone: 'America/Denver',
        market: baseMarket,
      })
    );
    expect(afterHoursHtml).toContain('stocks-status-pill is-extended');
    expect(afterHoursHtml).toContain('Market Open · After-Hours');
    expect(afterHoursHtml).toContain('Closes in 34m 00s');

    // Wed 8:15 PM ET -> Daily maintenance pause (8-9 PM ET), opens in 45m
    const pauseHtml = renderToStaticMarkup(
      createElement(StocksSlide, {
        now: new Date('2026-12-09T20:15:00-05:00'),
        timezone: 'America/Denver',
        market: baseMarket,
      })
    );
    expect(pauseHtml).toContain('stocks-status-pill is-closed');
    expect(pauseHtml).toContain('Market Closed · Daily Pause');
    expect(pauseHtml).toContain('Opens in 45m 00s');

    // Wed 9:15 PM ET -> Overnight session
    const overnightHtml = renderToStaticMarkup(
      createElement(StocksSlide, {
        now: new Date('2026-12-09T21:15:00-05:00'),
        timezone: 'America/Denver',
        market: baseMarket,
      })
    );
    expect(overnightHtml).toContain('stocks-status-pill is-extended');
    expect(overnightHtml).toContain('Market Open · Overnight');
    expect(overnightHtml).not.toContain('stocks-countdown-pill');

    // Sat Dec 12 at 11:00 AM ET -> Weekend Closed
    const weekendHtml = renderToStaticMarkup(
      createElement(StocksSlide, {
        now: new Date('2026-12-12T11:00:00-05:00'),
        timezone: 'America/Denver',
        market: {
          ...baseMarket,
          isMarketOpen: false,
          tradingDate: '2026-12-11',
        },
      })
    );
    expect(weekendHtml).toContain('stocks-status-pill is-closed');
    expect(weekendHtml).toContain('Market Closed · Fri, Dec 11');
    expect(weekendHtml).not.toContain('stocks-countdown-pill');
  });
});
