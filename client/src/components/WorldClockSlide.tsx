import { useMemo } from 'react';
import { Moon, Sun, Sunrise, Sunset } from 'lucide-react';
import {
  US_INTERNAL_BORDERS_PATH,
  US_LOWER_48_VIEWBOX,
  US_OUTLINE_PATH,
  US_TIME_ZONES,
  US_TZ_DIVIDER_PATHS,
  projectUsAlbers,
  resolveUsTimeZoneId,
  type UsTimeZoneId,
} from '../data/usTimeZoneMaps';
import { formatClock } from '../utils/date';
import { formatDurationShort } from '../utils/solar';
import {
  computeUsSolarTerminator,
  isUsZoneDaylight,
  type UsSolarTerminator,
} from '../utils/sunTerminator';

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
}

/** Clean visual anchor coordinates (in Albers 975x610 space) for subtle zone code watermarks */
const ZONE_LABEL_ANCHORS: Record<UsTimeZoneId, readonly [number, number]> = {
  pacific: [112, 224],
  mountain: [284, 248],
  central: [512, 302],
  eastern: [774, 294],
};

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
    };
  } catch {
    return {
      hour: date.getHours(),
      minute: date.getMinutes(),
      second: date.getSeconds(),
      dateLabel: '',
      tzAbbr: timeZone,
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

function getSolarStatusMeta(terminator: UsSolarTerminator): {
  icon: 'sunrise' | 'sunset' | 'day' | 'night';
  label: string;
} {
  if (terminator.isLineOverUs && terminator.phase === 'sunrise') {
    return { icon: 'sunrise', label: 'Sunrise line · Night west / Day east' };
  }
  if (terminator.isLineOverUs && terminator.phase === 'sunset') {
    return { icon: 'sunset', label: 'Sunset line · Day west / Night east' };
  }
  const countdown =
    terminator.nextCrossingMinutes !== null
      ? formatDurationShort(terminator.nextCrossingMinutes)
      : null;

  if (terminator.phase === 'sunrise') {
    return {
      icon: 'sunrise',
      label: countdown ? `Dawn approaching · Sunrise in ${countdown}` : 'Dawn approaching East Coast',
    };
  }
  if (terminator.phase === 'sunset') {
    return {
      icon: 'sunset',
      label: countdown ? `Dusk fading west · Sunrise in ${countdown}` : 'Dusk fading off West Coast',
    };
  }
  if (terminator.phase === 'all-day') {
    return {
      icon: 'day',
      label: countdown ? `Daylight across lower 48 · Sunset in ${countdown}` : 'Daylight across lower 48',
    };
  }
  return {
    icon: 'night',
    label: countdown ? `Night across lower 48 · Sunrise in ${countdown}` : 'Night across lower 48',
  };
}

function UsCombinedSunMap({
  terminator,
  homeZoneId,
  homePoint,
}: {
  terminator: UsSolarTerminator;
  homeZoneId: UsTimeZoneId | null;
  homePoint: readonly [number, number] | null;
}) {
  return (
    <svg
      className={`us-combined-map-svg us-solar-phase-${terminator.phase}`}
      viewBox={US_LOWER_48_VIEWBOX}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label="Combined lower-48 US time zones map with live solar terminator line"
    >
      <defs>
        <clipPath id="us-l48-outline-clip">
          <path d={US_OUTLINE_PATH} />
        </clipPath>

        <filter id="us-l48-drop-shadow" x="-6%" y="-6%" width="112%" height="114%">
          <feDropShadow
            dx="0"
            dy="6"
            stdDeviation="10"
            floodColor="#020617"
            floodOpacity="0.34"
          />
        </filter>

        <filter id="us-sun-night-blur" x="-25%" y="-25%" width="150%" height="150%">
          <feGaussianBlur stdDeviation="20" />
        </filter>

        <filter id="us-sun-twilight-blur" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="11" />
        </filter>

        <filter id="us-sun-line-glow" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="5.5" />
        </filter>
      </defs>

      {/* Ambient silhouette base */}
      <path
        d={US_OUTLINE_PATH}
        className="us-map-base"
        filter="url(#us-l48-drop-shadow)"
      />

      {/* Everything clipped cleanly inside the lower-48 US outline */}
      <g clipPath="url(#us-l48-outline-clip)">
        {/* 4 Distinctly tinted time zones */}
        {US_TIME_ZONES.map((zone) => (
          <path
            key={zone.id}
            d={zone.zonePath}
            className={`us-map-tz-fill us-map-tz-${zone.id} ${homeZoneId === zone.id ? 'us-map-tz-home' : ''}`}
          />
        ))}

        {/* Internal state borders */}
        <path
          d={US_INTERNAL_BORDERS_PATH}
          className="us-map-state-borders"
          strokeWidth="1.25"
        />

        {/* Solar night veil (softly feathered twilight + deep night) */}
        {terminator.nightPath && (
          <path
            d={terminator.nightPath}
            className="us-map-night-twilight"
            filter="url(#us-sun-twilight-blur)"
          />
        )}
        {terminator.deepNightPath && (
          <path
            d={terminator.deepNightPath}
            className="us-map-night-deep"
            filter="url(#us-sun-night-blur)"
          />
        )}

        {/* Warm atmospheric dawn/dusk horizon glow */}
        {terminator.twilightBandPath && (
          <path
            d={terminator.twilightBandPath}
            className={`us-map-twilight-band us-map-twilight-${terminator.phase}`}
            filter="url(#us-sun-twilight-blur)"
          />
        )}

        {/* Crisp interior US time zone boundary lines (drawn above night veil so lines stay sharp) */}
        <g className="us-map-tz-dividers">
          {US_TZ_DIVIDER_PATHS.map((d, idx) => (
            <g key={idx}>
              <path
                d={d}
                className="us-map-tz-divider-casing"
                strokeWidth="4.4"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              <path
                d={d}
                className="us-map-tz-divider"
                strokeWidth="2.1"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            </g>
          ))}
        </g>

        {/* Luminous solar terminator ("sun line") */}
        {terminator.sunLinePath && (
          <g className={`us-map-sun-line-group us-map-sun-${terminator.phase}`}>
            <path
              d={terminator.sunLinePath}
              className="us-map-sun-line-bloom"
              strokeWidth="12"
              strokeLinecap="round"
              filter="url(#us-sun-line-glow)"
            />
            <path
              d={terminator.sunLinePath}
              className="us-map-sun-line-core"
              strokeWidth="2.6"
              strokeLinecap="round"
            />
          </g>
        )}
      </g>

      {/* Outer lower-48 coastline and international borders */}
      <path
        d={US_OUTLINE_PATH}
        className="us-map-outline"
        strokeWidth="1.9"
        strokeLinejoin="round"
      />

      {/* Subtle zone watermark labels */}
      {US_TIME_ZONES.map((zone) => {
        const [baseX, baseY] = ZONE_LABEL_ANCHORS[zone.id];
        let x = baseX;
        let y = baseY;

        // Nudge watermark slightly if the home location beacon sits close to it
        if (homePoint && Math.hypot(homePoint[0] - x, homePoint[1] - y) < 62) {
          y = homePoint[1] > y ? y - 48 : y + 48;
        }

        return (
          <text
            key={zone.id}
            x={x}
            y={y}
            textAnchor="middle"
            dominantBaseline="central"
            className={`us-map-zone-watermark us-map-zone-watermark-${zone.id}`}
          >
            {zone.shortCode}
          </text>
        );
      })}

      {/* Glowing sun node along the active sun line */}
      {terminator.sunMarkerPoint && (
        <g
          className={`us-map-sun-marker us-map-sun-${terminator.phase}`}
          aria-hidden="true"
        >
          <circle
            cx={terminator.sunMarkerPoint[0]}
            cy={terminator.sunMarkerPoint[1]}
            r="14"
            className="us-map-sun-marker-halo"
          />
          <circle
            cx={terminator.sunMarkerPoint[0]}
            cy={terminator.sunMarkerPoint[1]}
            r="5.5"
            className="us-map-sun-marker-dot"
            strokeWidth="2"
          />
        </g>
      )}

      {/* Home location beacon */}
      {homePoint && (
        <g className="us-map-home-pin" aria-hidden="true">
          <circle cx={homePoint[0]} cy={homePoint[1]} r="13" className="tz-home-pin-halo" />
          <circle
            cx={homePoint[0]}
            cy={homePoint[1]}
            r="4.6"
            className="tz-home-pin-dot"
            strokeWidth="2"
          />
        </g>
      )}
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

  // Recompute astronomical solar terminator & daylight states once per minute
  const minuteBucket = Math.floor(now.getTime() / 60_000);
  const { terminator, zoneDaylight } = useMemo(() => {
    const sampleDate = new Date(minuteBucket * 60_000);
    const term = computeUsSolarTerminator(sampleDate);
    const daylightMap: Record<UsTimeZoneId, boolean> = {
      pacific: isUsZoneDaylight(sampleDate, 'pacific'),
      mountain: isUsZoneDaylight(sampleDate, 'mountain'),
      central: isUsZoneDaylight(sampleDate, 'central'),
      eastern: isUsZoneDaylight(sampleDate, 'eastern'),
    };
    return { terminator: term, zoneDaylight: daylightMap };
  }, [minuteBucket]);

  const solarStatus = getSolarStatusMeta(terminator);

  return (
    <section className="slide-panel world-clock-slide" aria-label="US Time Zones">
      <div className="slide-header">
        <div className="slide-header-left">
          <h2 className="slide-title">US Time Zones</h2>
        </div>
        <span className={`us-solar-status-pill us-solar-status-${solarStatus.icon}`}>
          {solarStatus.icon === 'sunrise' && <Sunrise size={14} />}
          {solarStatus.icon === 'sunset' && <Sunset size={14} />}
          {solarStatus.icon === 'day' && <Sun size={14} />}
          {solarStatus.icon === 'night' && <Moon size={14} />}
          <span>{solarStatus.label}</span>
        </span>
      </div>

      {/* Digital time strip above the combined lower-48 map (West -> East) */}
      <div className="world-clock-grid us-tz-strip">
        {US_TIME_ZONES.map((zone) => {
          const parts = getZoneTimeParts(now, zone.timezone);
          const isDay = zoneDaylight[zone.id];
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
              className={`world-clock-card us-tz-card us-tz-zone-${zone.id} ${isDay ? 'city-day' : 'city-night'} ${isHome ? 'us-tz-card-home' : ''}`}
            >
              <div className="world-clock-card-top">
                <div className="world-clock-city-meta">
                  <div className="world-clock-city-heading">
                    <span className={`us-tz-swatch us-tz-swatch-${zone.id}`} aria-hidden="true" />
                    <span className="world-clock-city-name">{zone.name}</span>
                  </div>
                  <span className="world-clock-city-sub">{zone.cities}</span>
                </div>
                <span
                  className={`world-clock-offset-pill ${isHome && Math.abs(offsetDiff) < 1 ? 'us-tz-pill-home' : ''}`}
                >
                  {isDay ? <Sun size={12} /> : <Moon size={12} />}
                  {relLabel}
                </span>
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

      {/* Combined lower-48 map with tinted time zones and live sun line */}
      <div className="us-combined-map-stage">
        <UsCombinedSunMap
          terminator={terminator}
          homeZoneId={homeZoneId}
          homePoint={projectedHome}
        />
      </div>
    </section>
  );
}
