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
        now: new Date('2026-12-03T15:45:00-07:00'),
        timezone: 'America/Denver',
        market: {
          fetchedAt: '2026-12-03T15:44:00-07:00',
          stale: false,
          isMarketOpen: true,
          tradingDate: '2026-12-03',
          quotes: [
            {
              symbol: 'SPY',
              name: 'SPDR S&P 500 ETF Trust',
              price: 598.42,
              previousClose: 594.24,
              changePercent: 0.7,
              tradingDate: '2026-12-03',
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

  it('renders an Opens in countdown pill in the header within 1 hour before market open', () => {
    const html = renderToStaticMarkup(
      createElement(StocksSlide, {
        now: new Date('2026-12-04T08:47:42-05:00'),
        timezone: 'America/Denver',
        market: {
          fetchedAt: '2026-12-04T08:45:00-05:00',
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
        },
      })
    );

    expect(html).toContain('Market Closed · Thu, Dec 3');
    expect(html).toContain('stocks-countdown-opens');
    expect(html).toContain('Opens in 42m 18s');
  });

  it('renders a Closes in countdown pill in the header within 1 hour before market close', () => {
    const html = renderToStaticMarkup(
      createElement(StocksSlide, {
        now: new Date('2026-12-04T15:18:15-05:00'),
        timezone: 'America/Denver',
        market: {
          fetchedAt: '2026-12-04T15:15:00-05:00',
          stale: false,
          isMarketOpen: true,
          tradingDate: '2026-12-04',
          quotes: [
            {
              symbol: 'SPY',
              price: 598.42,
              previousClose: 594.24,
              changePercent: 0.7,
              tradingDate: '2026-12-04',
              isMarketOpen: true,
            },
          ],
        },
      })
    );

    expect(html).toContain('Market Open · Live');
    expect(html).toContain('stocks-countdown-closes');
    expect(html).toContain('Closes in 41m 45s');
  });
});
