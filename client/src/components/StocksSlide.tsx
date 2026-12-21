import { useId } from 'react';
import { Clock, Minus, TrendingDown, TrendingUp } from 'lucide-react';
import type { MarketData } from '../../../shared/types';
import { getDateKeyInTimeZone, parseDateKey } from '../utils/date';
import {
  getMarketSessionStatus,
  isCryptoQuote,
  type MarketSessionPhase,
} from '../utils/marketSession';

interface StocksSlideProps {
  now: Date;
  timezone: string;
  market: MarketData | null;
}

type QuoteDirection = 'up' | 'down' | 'flat';

const NUMBER_FORMATTER = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatMoney(value: number): string {
  return NUMBER_FORMATTER.format(value);
}

function formatSessionLabel(
  tradingDate: string,
  todayKey: string,
  phase: MarketSessionPhase
): string {
  switch (phase) {
    case '24x7':
      return 'Market Open · 24/7';
    case 'regular':
      return 'Market Open · Live';
    case 'pre':
      return 'Market Open · Pre-Market';
    case 'post':
      return 'Market Open · After-Hours';
    case 'overnight':
      return 'Market Open · Overnight';
    case 'pause':
      return 'Market Closed · Daily Pause';
    case 'closed': {
      if (tradingDate === todayKey) return 'Market Closed';
      const weekday = new Intl.DateTimeFormat('en-US', {
        timeZone: 'UTC',
        weekday: 'short',
        month: 'short',
        day: 'numeric',
      }).format(parseDateKey(tradingDate));
      return `Market Closed · ${weekday}`;
    }
  }
}

export function buildSparklinePaths(
  values: readonly number[],
  width: number = 220,
  height: number = 96
): { linePath: string; areaPath: string } | null {
  const clean = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (clean.length < 2) return null;

  const padX = 2;
  const padTop = 5;
  const padBottom = 12;
  const usableW = width - padX * 2;
  const usableH = height - padTop - padBottom;

  const min = Math.min(...clean);
  const max = Math.max(...clean);
  const span = max - min;

  const points = clean.map((val, idx) => {
    const x = padX + (idx / (clean.length - 1)) * usableW;
    const normalized = span > 0 ? (val - min) / span : 0.5;
    const y = padTop + (1 - normalized) * usableH;
    return {
      x: Math.round(x * 100) / 100,
      y: Math.round(y * 100) / 100,
    };
  });

  const linePath = points
    .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`)
    .join(' ');
  const first = points[0];
  const last = points[points.length - 1];
  const areaPath = `${linePath} L ${last.x} ${height} L ${first.x} ${height} Z`;

  return { linePath, areaPath };
}

interface StockSparklineProps {
  values: readonly number[];
  direction: QuoteDirection;
  symbol: string;
}

function StockSparkline({ values, direction, symbol }: StockSparklineProps) {
  const gradientId = useId();
  const paths = buildSparklinePaths(values);
  if (!paths) return null;

  return (
    <div
      className={`stock-sparkline stock-sparkline-${direction}`}
      aria-label={`${symbol} 30-day trend`}
    >
      <svg
        className="stock-sparkline-svg"
        viewBox="0 0 220 96"
        preserveAspectRatio="none"
        role="img"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.46" />
            <stop offset="68%" stopColor="currentColor" stopOpacity="0.14" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={paths.areaPath} fill={`url(#${gradientId})`} />
        <path
          d={paths.linePath}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <span className="stock-sparkline-caption">*30 Days</span>
    </div>
  );
}

function getGridClassName(count: number): string {
  if (count === 1) return 'stocks-card-grid stocks-card-grid-single';
  if (count === 2) return 'stocks-card-grid stocks-card-grid-hero';
  if (count <= 4) return 'stocks-card-grid stocks-card-grid-quad';
  return 'stocks-card-grid stocks-card-grid-compact';
}

export function StocksSlide({ now, timezone, market }: StocksSlideProps) {
  const todayKey = getDateKeyInTimeZone(now, timezone);
  const quotes = market?.quotes ?? [];
  const sessionStatus = market ? getMarketSessionStatus(now, market) : null;
  const allCrypto = quotes.length > 0 && quotes.every(isCryptoQuote);

  const updatedLabel = market?.fetchedAt
    ? new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        hour: 'numeric',
        minute: '2-digit',
      }).format(new Date(market.fetchedAt))
    : null;

  return (
    <section className="slide-panel stocks-slide" aria-label="Markets & Stocks">
      <div className="slide-header stocks-slide-header">
        <div className="slide-header-left stocks-header-left">
          <h2 className="slide-title">Markets</h2>
          {market && sessionStatus && (
            <div className="stocks-status-group">
              <span
                className={`stocks-status-pill ${
                  sessionStatus.phase === 'regular' || sessionStatus.phase === '24x7'
                    ? 'is-live'
                    : sessionStatus.isOpen
                      ? 'is-extended'
                      : 'is-closed'
                }`}
              >
                <span
                  className={
                    sessionStatus.phase === 'regular' || sessionStatus.phase === '24x7'
                      ? 'market-live-dot'
                      : sessionStatus.isOpen
                        ? 'market-extended-dot'
                        : 'market-closed-dot'
                  }
                  aria-hidden="true"
                />
                {formatSessionLabel(market.tradingDate, todayKey, sessionStatus.phase)}
              </span>
              {sessionStatus.countdown && (
                <span
                  className={`stocks-countdown-pill stocks-countdown-${sessionStatus.countdown.kind}`}
                >
                  <Clock className="stocks-countdown-icon" strokeWidth={2.2} aria-hidden="true" />
                  <span>{sessionStatus.countdown.label}</span>
                </span>
              )}
            </div>
          )}
        </div>
        {updatedLabel && (
          <span className="slide-subtitle">
            {market?.stale ? 'Cached · ' : ''}Updated {updatedLabel}
          </span>
        )}
      </div>

      {quotes.length === 0 ? (
        <div className="slide-empty">
          <p>No market quotes available yet.</p>
        </div>
      ) : (
        <div className={getGridClassName(quotes.length)}>
          {quotes.map((quote) => {
            const direction: QuoteDirection =
              quote.changePercent > 0 ? 'up' : quote.changePercent < 0 ? 'down' : 'flat';
            const rawDollarChange = quote.price - quote.previousClose;
            const dollarChange = Math.abs(rawDollarChange) < 0.005 ? 0 : rawDollarChange;
            const dollarSign = dollarChange > 0 ? '+' : dollarChange < 0 ? '-' : '';
            const dollarText = `${dollarSign}$${formatMoney(Math.abs(dollarChange))}`;

            const pctValue = Math.abs(quote.changePercent) < 0.005 ? 0 : quote.changePercent;
            const pctSign = pctValue > 0 ? '+' : pctValue < 0 ? '-' : '';
            const pctText = `${pctSign}${Math.abs(pctValue).toFixed(2)}%`;

            const hasSparkline = Array.isArray(quote.history) && quote.history.length >= 2;
            const quoteIsCrypto = isCryptoQuote(quote);

            return (
              <article
                key={quote.symbol}
                className={`stock-card stock-card-${direction}`}
              >
                <div className="stock-card-top">
                  <div className="stock-card-identity">
                    {quote.name && (
                      <div className="stock-card-name" title={quote.name}>
                        {quote.name}
                      </div>
                    )}
                    <div className="stock-card-symbol">
                      {quote.symbol}
                      {quoteIsCrypto && !allCrypto && (
                        <span className="stock-card-247-badge" title="Trades 24/7">
                          24/7
                        </span>
                      )}
                    </div>
                  </div>

                  {hasSparkline && (
                    <StockSparkline
                      values={quote.history!}
                      direction={direction}
                      symbol={quote.symbol}
                    />
                  )}
                </div>

                <div className="stock-card-bottom">
                  <div className="stock-card-metrics">
                    <div className="stock-card-price">${formatMoney(quote.price)}</div>
                    <div className={`stock-card-change stock-change-${direction}`}>
                      {direction === 'up' ? (
                        <TrendingUp className="stock-card-trend-icon" strokeWidth={2.2} />
                      ) : direction === 'down' ? (
                        <TrendingDown className="stock-card-trend-icon" strokeWidth={2.2} />
                      ) : (
                        <Minus className="stock-card-trend-icon" strokeWidth={2.2} />
                      )}
                      <span>{dollarText}</span>
                    </div>
                  </div>

                  <div className={`stock-card-percent stock-change-${direction}`}>
                    {pctText}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
