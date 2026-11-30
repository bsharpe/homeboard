import { Moon, Sun } from 'lucide-react';
import {
  US_INTERNAL_BORDERS_PATH,
  US_OUTLINE_PATH,
  US_TIME_ZONES,
  projectUsAlbers,
  resolveUsTimeZoneId,
  type UsTimeZoneMapSpec,
} from '../data/usTimeZoneMaps';
import { formatClock } from '../utils/date';

interface WorldClockSlideProps {
  now: Date;
  homeTimezone: string;
  clockFormat: '12h' | '24h';
  homeLocation?: {
    name: string;
    latitude: number;
    longitude: number;
  };
}

interface ZoneTimeParts {
  hour: number;
  minute: number;
  second: number;
  dateLabel: string;
  tzAbbr: string;
  isDay: boolean;
}

function getZoneTimeParts(date: Date, timeZone: string): ZoneTimeParts {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      timeZoneName: 'short',
    }).formatToParts(date);

    const rawHour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
    const hour = rawHour === 24 ? 0 : rawHour;
    const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    const second = Number(parts.find((p) => p.type === 'second')?.value ?? '0');
    const weekday = parts.find((p) => p.type === 'weekday')?.value ?? '';
    const month = parts.find((p) => p.type === 'month')?.value ?? '';
    const day = parts.find((p) => p.type === 'day')?.value ?? '';
    const tzAbbr = parts.find((p) => p.type === 'timeZoneName')?.value ?? '';

    return {
      hour,
      minute,
      second,
      dateLabel: `${weekday}, ${month} ${day}`,
      tzAbbr,
      isDay: hour >= 6 && hour < 19,
    };
  } catch {
    return {
      hour: date.getHours(),
      minute: date.getMinutes(),
      second: date.getSeconds(),
      dateLabel: '',
      tzAbbr: timeZone,
      isDay: true,
    };
  }
}

export function getOffsetMinutes(date: Date, timeZone: string): number {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const y = Number(parts.find((p) => p.type === 'year')?.value ?? '1970');
    const m = Number(parts.find((p) => p.type === 'month')?.value ?? '1');
    const d = Number(parts.find((p) => p.type === 'day')?.value ?? '1');
    const rawH = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
    const h = rawH === 24 ? 0 : rawH;
    const min = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    const sec = Number(parts.find((p) => p.type === 'second')?.value ?? '0');
    const asUtc = Date.UTC(y, m - 1, d, h, min, sec);
    return Math.round((asUtc - date.getTime()) / 60_000);
  } catch {
    return 0;
  }
}

function formatRelativeOffset(diffMinutes: number): string {
  if (Math.abs(diffMinutes) < 1) return 'Home';
  const sign = diffMinutes > 0 ? '+' : '-';
  const abs = Math.abs(diffMinutes);
  const hours = Math.floor(abs / 60);
  const mins = abs % 60;
  return mins === 0 ? `${sign}${hours}h` : `${sign}${hours}h ${mins}m`;
}

function formatUtcOffset(offsetMinutes: number): string {
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const hours = Math.floor(abs / 60);
  const mins = abs % 60;
  return mins === 0 ? `UTC${sign}${hours}` : `UTC${sign}${hours}:${String(mins).padStart(2, '0')}`;
}

function UsTimeZoneMapClock({
  zone,
  hour,
  minute,
  second,
  isDay,
  isHome,
  homePoint,
}: {
  zone: UsTimeZoneMapSpec;
  hour: number;
  minute: number;
  second: number;
  isDay: boolean;
  isHome: boolean;
  homePoint: [number, number] | null;
}) {
  const [vx, vy, vw, vh] = zone.viewBox;
  const [cx, cy] = zone.clockCenter;
  const r = zone.clockRadius;

  const hourAngle = ((hour % 12) + minute / 60) * 30;
  const minuteAngle = (minute + second / 60) * 6;
  const secondAngle = second * 6;

  // Scale strokes relative to each zone's viewBox height for uniform visual line weight
  const unit = vh / 540;

  // Show home location beacon if projected point lies clearly outside the clock bezel
  const showHomeDot =
    isHome &&
    homePoint !== null &&
    Math.hypot(homePoint[0] - cx, homePoint[1] - cy) > r * 1.08;

  const usClipId = `tz-us-clip-${zone.id}`;
  const zoneClipId = `tz-zone-clip-${zone.id}`;
  const fadeMaskId = `tz-fade-mask-${zone.id}`;
  const fadeGradId = `tz-fade-grad-${zone.id}`;
  const shadowId = `tz-clock-shadow-${zone.id}`;

  return (
    <svg
      className={`tz-map-svg ${isDay ? 'tz-clock-day' : 'tz-clock-night'} ${isHome ? 'tz-map-home' : ''}`}
      viewBox={`${vx} ${vy} ${vw} ${vh}`}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label={`${zone.name} Time Zone map with analog clock`}
    >
      <defs>
        <clipPath id={usClipId}>
          <path d={US_OUTLINE_PATH} />
        </clipPath>
        <clipPath id={zoneClipId}>
          <path d={zone.zonePath} />
        </clipPath>
        <radialGradient id={fadeGradId} cx="50%" cy="50%" r="52%">
          <stop offset="55%" stopColor="#ffffff" stopOpacity="1" />
          <stop offset="88%" stopColor="#ffffff" stopOpacity="0.35" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
        <mask id={fadeMaskId}>
          <rect x={vx} y={vy} width={vw} height={vh} fill={`url(#${fadeGradId})`} />
        </mask>
        <filter id={shadowId} x="-35%" y="-35%" width="170%" height="170%">
          <feDropShadow
            dx="0"
            dy={4 * unit}
            stdDeviation={6.5 * unit}
            floodColor="#020617"
            floodOpacity="0.45"
          />
        </filter>
      </defs>

      {/* Subtle feathered neighboring US context */}
      <g mask={`url(#${fadeMaskId})`} className="tz-map-context">
        <path
          d={US_OUTLINE_PATH}
          className="tz-context-land"
          strokeWidth={1.4 * unit}
          strokeLinejoin="round"
        />
        <path
          d={US_INTERNAL_BORDERS_PATH}
          className="tz-context-borders"
          strokeWidth={1.0 * unit}
        />
      </g>

      {/* Active time zone landmass (US ∩ Time Zone) */}
      <g clipPath={`url(#${usClipId})`}>
        <path d={zone.zonePath} className="tz-zone-fill" />
      </g>

      {/* Internal state borders within this time zone */}
      <g clipPath={`url(#${zoneClipId})`}>
        <path
          d={US_INTERNAL_BORDERS_PATH}
          className="tz-zone-state-borders"
          strokeWidth={1.35 * unit}
        />
      </g>

      {/* Crisp highlighted perimeter of this time zone (coastline + TZ boundary lines) */}
      <g clipPath={`url(#${zoneClipId})`}>
        <path
          d={US_OUTLINE_PATH}
          className="tz-zone-outline"
          strokeWidth={2.5 * unit}
          strokeLinejoin="round"
        />
      </g>
      <g clipPath={`url(#${usClipId})`}>
        <path
          d={zone.dividerPath}
          className="tz-zone-outline"
          strokeWidth={2.5 * unit}
          strokeLinejoin="round"
        />
      </g>

      {/* Subtle home location marker inside the home time zone */}
      {showHomeDot && homePoint && (
        <g className="tz-home-pin" aria-hidden="true">
          <circle
            cx={homePoint[0]}
            cy={homePoint[1]}
            r={11 * unit}
            className="tz-home-pin-halo"
          />
          <circle
            cx={homePoint[0]}
            cy={homePoint[1]}
            r={4.2 * unit}
            className="tz-home-pin-dot"
            strokeWidth={1.8 * unit}
          />
        </g>
      )}

      {/* Analog clock face positioned directly on the time zone map */}
      <g className="tz-clock-face" filter={`url(#${shadowId})`}>
        <circle
          cx={cx}
          cy={cy}
          r={r}
          className="tz-clock-dial"
          strokeWidth={r * 0.062}
        />
        <circle
          cx={cx}
          cy={cy}
          r={r * 0.92}
          className="tz-clock-inner-ring"
          strokeWidth={r * 0.015}
        />

        {Array.from({ length: 12 }).map((_, i) => {
          const angle = i * 30;
          const isTwelve = i === 0;
          const isMajor = i % 3 === 0;
          const outerY = cy - r * 0.84;
          const innerY = cy - r * (isTwelve ? 0.64 : isMajor ? 0.68 : 0.76);
          return (
            <line
              key={i}
              x1={cx}
              y1={outerY}
              x2={cx}
              y2={innerY}
              transform={`rotate(${angle} ${cx} ${cy})`}
              className={
                isTwelve
                  ? 'tz-clock-tick-twelve'
                  : isMajor
                    ? 'tz-clock-tick-major'
                    : 'tz-clock-tick-minor'
              }
              strokeWidth={r * (isTwelve ? 0.072 : isMajor ? 0.056 : 0.03)}
            />
          );
        })}

        {/* Hour hand */}
        <line
          x1={cx}
          y1={cy + r * 0.08}
          x2={cx}
          y2={cy - r * 0.48}
          transform={`rotate(${hourAngle} ${cx} ${cy})`}
          className="tz-clock-hand-hour"
          strokeWidth={r * 0.09}
        />
        {/* Minute hand */}
        <line
          x1={cx}
          y1={cy + r * 0.1}
          x2={cx}
          y2={cy - r * 0.7}
          transform={`rotate(${minuteAngle} ${cx} ${cy})`}
          className="tz-clock-hand-minute"
          strokeWidth={r * 0.058}
        />
        {/* Second hand */}
        <line
          x1={cx}
          y1={cy + r * 0.18}
          x2={cx}
          y2={cy - r * 0.74}
          transform={`rotate(${secondAngle} ${cx} ${cy})`}
          className="tz-clock-hand-second"
          strokeWidth={r * 0.028}
        />
        <circle cx={cx} cy={cy} r={r * 0.072} className="tz-clock-center-dot" />
      </g>
    </svg>
  );
}

export function WorldClockSlide({
  now,
  homeTimezone,
  clockFormat,
  homeLocation,
}: WorldClockSlideProps) {
  const homeOffset = getOffsetMinutes(now, homeTimezone);
  const homeZoneId = resolveUsTimeZoneId(homeTimezone);
  const projectedHome = homeLocation
    ? projectUsAlbers(homeLocation.longitude, homeLocation.latitude)
    : null;

  return (
    <section className="slide-panel world-clock-slide" aria-label="US Time Zones">
      <div className="slide-header">
        <div className="slide-header-left">
          <h2 className="slide-title">US Time Zones</h2>
        </div>
        <span className="slide-subtitle">Pacific · Mountain · Central · Eastern</span>
      </div>

      <div className="world-clock-grid us-tz-grid">
        {US_TIME_ZONES.map((zone) => {
          const parts = getZoneTimeParts(now, zone.timezone);
          const { time, period } = formatClock(now, zone.timezone, clockFormat, false);
          const zoneOffset = getOffsetMinutes(now, zone.timezone);
          const offsetDiff = zoneOffset - homeOffset;
          const isHome =
            homeZoneId !== null ? homeZoneId === zone.id : Math.abs(offsetDiff) < 1;
          const relLabel = formatRelativeOffset(offsetDiff);
          const utcLabel = formatUtcOffset(zoneOffset);

          return (
            <div
              key={zone.id}
              className={`world-clock-card us-tz-card ${parts.isDay ? 'city-day' : 'city-night'} ${isHome ? 'us-tz-card-home' : ''}`}
            >
              <div className="world-clock-card-top">
                <div className="world-clock-city-meta">
                  <span className="world-clock-city-name">{zone.name}</span>
                  <span className="world-clock-city-sub">{zone.cities}</span>
                </div>
                <span
                  className={`world-clock-offset-pill ${isHome && Math.abs(offsetDiff) < 1 ? 'us-tz-pill-home' : ''}`}
                >
                  {parts.isDay ? <Sun size={13} /> : <Moon size={13} />}
                  {relLabel}
                </span>
              </div>

              <div className="us-tz-map-stage">
                <UsTimeZoneMapClock
                  zone={zone}
                  hour={parts.hour}
                  minute={parts.minute}
                  second={parts.second}
                  isDay={parts.isDay}
                  isHome={isHome}
                  homePoint={isHome ? projectedHome : null}
                />
              </div>

              <div className="world-clock-digital">
                <span className="world-clock-time">{time}</span>
                {period && <span className="world-clock-period">{period}</span>}
              </div>

              <div className="world-clock-footer">
                <span>{parts.dateLabel}</span>
                <span className="world-clock-tz">
                  {parts.tzAbbr} · {utcLabel}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
