import { useMemo } from 'react';
import {
  Compass,
  Leaf,
  Moon,
  Snowflake,
  Sparkles,
  Sprout,
  Sun,
  Sunrise,
  Sunset,
} from 'lucide-react';
import {
  US_TIME_ZONES,
  resolveUsTimeZoneId,
  type UsTimeZoneId,
} from '../data/usTimeZoneMaps';
import { formatClock } from '../utils/date';
import {
  SEASONAL_COUNTDOWN_DAYS,
  formatSeasonalCountdown,
  getEarthAxialState,
  getSeasonalMilestones,
  type EarthAxialState,
  type SeasonalMilestoneId,
  type SeasonalMilestonesSummary,
} from '../utils/earthAstronomy';
import { formatDurationShort } from '../utils/solar';
import {
  computeUsSolarTerminator,
  isUsZoneDaylight,
  type UsSolarTerminator,
} from '../utils/sunTerminator';
import { EarthSunGlobe } from './EarthSunGlobe';

interface WorldClockSlideProps {
  now: Date;
  homeTimezone: string;
  clockFormat: '12h' | '24h';
  theme?: 'dark' | 'light';
  homeLocation?: {
    name: string;
    latitude: number;
    longitude: number;
  };
  slideDurationSeconds?: number;
}

interface ZoneTimeParts {
  hour: number;
  minute: number;
  second: number;
  dateLabel: string;
  tzAbbr: string;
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

function formatLat(lat: number): string {
  const dir = lat >= 0 ? 'N' : 'S';
  return `${Math.abs(lat).toFixed(1)}° ${dir}`;
}

function formatLon(lon: number): string {
  const dir = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lon).toFixed(1)}° ${dir}`;
}

function getSolarStatusMeta(terminator: UsSolarTerminator): {
  icon: 'sunrise' | 'sunset' | 'day' | 'night';
  label: string;
} {
  if (terminator.isLineOverUs && terminator.phase === 'sunrise') {
    return { icon: 'sunrise', label: 'Sunrise crossing US · Night west / Day east' };
  }
  if (terminator.isLineOverUs && terminator.phase === 'sunset') {
    return { icon: 'sunset', label: 'Sunset crossing US · Day west / Night east' };
  }
  const countdown =
    terminator.nextCrossingMinutes !== null
      ? formatDurationShort(terminator.nextCrossingMinutes)
      : null;

  if (terminator.phase === 'sunrise') {
    return {
      icon: 'sunrise',
      label: countdown ? `Dawn approaching US · Sunrise in ${countdown}` : 'Dawn approaching East Coast',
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
      label: countdown ? `US in daylight · Sunset in ${countdown}` : 'US in daylight',
    };
  }
  return {
    icon: 'night',
    label: countdown ? `US in night · Sunrise in ${countdown}` : 'US in night',
  };
}

function SeasonalIcon({ id, size = 14 }: { id: SeasonalMilestoneId; size?: number }) {
  switch (id) {
    case 'spring-equinox':
      return <Sprout size={size} />;
    case 'summer-solstice':
      return <Sun size={size} />;
    case 'autumn-equinox':
      return <Leaf size={size} />;
    case 'winter-solstice':
      return <Snowflake size={size} />;
  }
}

/**
 * Side-view ecliptic diagram showing Earth's exact current sunward axial tilt
 * with parallel sun rays from the right, vertical 0° reference, and subsolar latitude.
 */
function EarthTiltPanel({ axial }: { axial: EarthAxialState }) {
  const cx = 86;
  const cy = 78;
  const r = 46;
  const tiltDeg = axial.sunwardTiltDeg;
  const tiltRad = (tiltDeg * Math.PI) / 180;
  const absTilt = Math.abs(tiltDeg);

  // Wedge arc between vertical 0° (up) and tilted North axis at radius 61
  const arcR = 59;
  const arcEndX = cx + Math.sin(tiltRad) * arcR;
  const arcEndY = cy - Math.cos(tiltRad) * arcR;
  const sweepFlag = tiltDeg >= 0 ? 1 : 0;
  const showWedge = absTilt >= 1.2;

  // Tropics & polar circle y-offsets on the tilted disk
  const tropicDy = r * Math.sin((23.439 * Math.PI) / 180);
  const polarDy = r * Math.sin((66.561 * Math.PI) / 180);
  const tropicHalfW = Math.sqrt(r * r - tropicDy * tropicDy);
  const polarHalfW = Math.sqrt(r * r - polarDy * polarDy);

  const signedTiltLabel = `${tiltDeg >= 0 ? '+' : '−'}${absTilt.toFixed(1)}°`;
  const directionBadge =
    absTilt < 1.2
      ? 'Balanced · Equinox'
      : tiltDeg > 0
        ? 'North Sunward'
        : 'South Sunward';

  return (
    <aside className="earth-side-panel earth-tilt-panel" aria-label="Earth Axial Tilt">
      <div className="earth-panel-header">
        <span className="earth-panel-eyebrow">
          <Compass size={13} />
          Axial Tilt
        </span>
        <span className="earth-tilt-badge">{directionBadge}</span>
      </div>

      <div className="earth-tilt-diagram-wrap">
        <svg
          className="earth-tilt-svg"
          viewBox="0 0 226 156"
          role="img"
          aria-label={`Side view of Earth tilted ${absTilt.toFixed(1)} degrees ${tiltDeg >= 0 ? 'toward' : 'away from'} the Sun`}
        >
          <defs>
            <clipPath id="earth-tilt-sphere-clip">
              <circle cx={cx} cy={cy} r={r} />
            </clipPath>
            <linearGradient id="earth-tilt-day-grad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#1e4f7a" />
              <stop offset="55%" stopColor="#2d74a8" />
              <stop offset="100%" stopColor="#60a5fa" />
            </linearGradient>
            <radialGradient id="earth-tilt-sun-source" cx="100%" cy="50%" r="55%">
              <stop offset="0%" stopColor="rgba(253, 224, 71, 0.55)" />
              <stop offset="48%" stopColor="rgba(245, 158, 11, 0.16)" />
              <stop offset="100%" stopColor="rgba(245, 158, 11, 0)" />
            </radialGradient>
          </defs>

          {/* Subtle golden sun glow along right edge */}
          <rect x="132" y="0" width="94" height="156" fill="url(#earth-tilt-sun-source)" />

          {/* Parallel incoming sun rays from the right */}
          {[cy - 30, cy, cy + 30].map((rayY, idx) => (
            <g key={rayY} className={idx === 1 ? 'tilt-sun-ray-main' : 'tilt-sun-ray'}>
              <line x1="212" y1={rayY} x2={idx === 1 ? cx + r + 8 : cx + r + 14} y2={rayY} />
              <polyline
                points={`${idx === 1 ? cx + r + 14 : cx + r + 20},${rayY - 3.5} ${idx === 1 ? cx + r + 8 : cx + r + 14},${rayY} ${idx === 1 ? cx + r + 14 : cx + r + 20},${rayY + 3.5}`}
              />
            </g>
          ))}
          <text x="211" y="21" textAnchor="end" className="tilt-sun-label">
            SUNLIGHT
          </text>

          {/* Vertical ecliptic perpendicular reference (0°) */}
          <line
            x1={cx}
            y1={cy - 68}
            x2={cx}
            y2={cy + 68}
            className="tilt-ref-line"
          />

          {/* Shaded angle wedge showing current sunward tilt */}
          {showWedge && (
            <path
              d={`M ${cx} ${cy} L ${cx} ${cy - arcR} A ${arcR} ${arcR} 0 0 ${sweepFlag} ${arcEndX.toFixed(1)} ${arcEndY.toFixed(1)} Z`}
              className="tilt-angle-wedge"
            />
          )}

          {/* Earth sphere */}
          <g clipPath="url(#earth-tilt-sphere-clip)">
            {/* Sunlit sphere base */}
            <circle cx={cx} cy={cy} r={r} fill="url(#earth-tilt-day-grad)" />

            {/* Tilted Equator, Tropics & Polar Circles */}
            <g transform={`rotate(${tiltDeg.toFixed(2)} ${cx} ${cy})`}>
              <line
                x1={cx - r}
                y1={cy}
                x2={cx + r}
                y2={cy}
                className="tilt-equator-line"
              />
              <line
                x1={cx - tropicHalfW}
                y1={cy - tropicDy}
                x2={cx + tropicHalfW}
                y2={cy - tropicDy}
                className="tilt-tropic-line"
              />
              <line
                x1={cx - tropicHalfW}
                y1={cy + tropicDy}
                x2={cx + tropicHalfW}
                y2={cy + tropicDy}
                className="tilt-tropic-line"
              />
              <line
                x1={cx - polarHalfW}
                y1={cy - polarDy}
                x2={cx + polarHalfW}
                y2={cy - polarDy}
                className="tilt-polar-line"
              />
              <line
                x1={cx - polarHalfW}
                y1={cy + polarDy}
                x2={cx + polarHalfW}
                y2={cy + polarDy}
                className="tilt-polar-line"
              />
            </g>

            {/* Night hemisphere (left side away from Sun) */}
            <rect
              x={cx - r - 2}
              y={cy - r - 2}
              width={r + 2}
              height={r * 2 + 4}
              className="tilt-night-half"
            />

            {/* Crisp vertical sun-line dividing day and night */}
            <line
              x1={cx}
              y1={cy - r}
              x2={cx}
              y2={cy + r}
              className="tilt-terminator-line"
            />
          </g>

          {/* Sphere outline */}
          <circle cx={cx} cy={cy} r={r} className="tilt-sphere-outline" />

          {/* Tilted spin axis rod & N / S caps */}
          <g transform={`rotate(${tiltDeg.toFixed(2)} ${cx} ${cy})`}>
            <line
              x1={cx}
              y1={cy - r - 18}
              x2={cx}
              y2={cy + r + 18}
              className="tilt-axis-rod"
            />
            <circle cx={cx} cy={cy - r - 18} r="7.5" className="tilt-pole-badge" />
            <text x={cx} y={cy - r - 17.5} textAnchor="middle" dominantBaseline="central" className="tilt-pole-text">
              N
            </text>
            <circle cx={cx} cy={cy + r + 18} r="7.5" className="tilt-pole-badge" />
            <text x={cx} y={cy + r + 18.5} textAnchor="middle" dominantBaseline="central" className="tilt-pole-text">
              S
            </text>
          </g>

          {/* Subsolar zenith dot where center ray strikes Earth */}
          <circle cx={cx + r} cy={cy} r="5.5" className="tilt-subsolar-halo" />
          <circle cx={cx + r} cy={cy} r="2.6" className="tilt-subsolar-dot" />
        </svg>
      </div>

      <div className="earth-tilt-readout">
        <div className="earth-tilt-primary">
          <span className="earth-tilt-angle">{signedTiltLabel}</span>
          <span className="earth-tilt-obliquity">
            of {axial.obliquityDeg.toFixed(1)}° max tilt
          </span>
        </div>
        <p className="earth-tilt-caption">{axial.tiltDirectionLabel}</p>
      </div>

      <div className="earth-tilt-metrics">
        <div className="earth-metric-row">
          <span className="earth-metric-label">Sun Overhead</span>
          <span className="earth-metric-value">
            {formatLat(axial.subsolar.latitude)}, {formatLon(axial.subsolar.longitude)}
          </span>
          <span className="earth-metric-sub">{axial.sunOverheadBand}</span>
        </div>
        <div className="earth-metric-row">
          <span className="earth-metric-label">Polar Daylight</span>
          <span className="earth-metric-value">{axial.polarLightLabel}</span>
        </div>
      </div>
    </aside>
  );
}

/**
 * Solstices & Equinoxes observatory panel featuring a glowing 5-day countdown highlight
 * whenever an astronomical solstice or equinox is within 5 days (including today).
 */
function SeasonalEventsPanel({
  milestones,
}: {
  milestones: SeasonalMilestonesSummary;
}) {
  const { activeSpecial, nextMilestone, yearMilestones } = milestones;
  const countdown = activeSpecial ? formatSeasonalCountdown(activeSpecial) : null;

  return (
    <aside className="earth-side-panel earth-seasons-panel" aria-label="Solstices and Equinoxes">
      <div className="earth-panel-header">
        <span className="earth-panel-eyebrow">
          <Sparkles size={13} />
          Solstices &amp; Equinoxes
        </span>
        {activeSpecial && (
          <span className="earth-countdown-pill-tag">5-Day Alert</span>
        )}
      </div>

      {activeSpecial && countdown ? (
        <div
          className={`earth-special-spotlight earth-special-${activeSpecial.id}`}
          role="status"
        >
          <div className="earth-special-top">
            <span className="earth-special-icon-wrap">
              <SeasonalIcon id={activeSpecial.id} size={17} />
            </span>
            <div className="earth-special-heading">
              <span className="earth-special-kicker">
                {activeSpecial.isToday
                  ? 'Astronomical Turning Point'
                  : `${activeSpecial.kind === 'solstice' ? 'Solstice' : 'Equinox'} Countdown`}
              </span>
              <h3 className="earth-special-name">{activeSpecial.label}</h3>
            </div>
            <span className="earth-special-days-badge">
              {countdown.headline}
            </span>
          </div>

          <div className="earth-special-detail">{countdown.detail}</div>
          <div className="earth-special-desc">{activeSpecial.description}</div>

          {/* 5-day visual countdown stepper: 5 -> 4 -> 3 -> 2 -> 1 -> Day */}
          <div className="earth-countdown-steps" aria-hidden="true">
            {Array.from({ length: SEASONAL_COUNTDOWN_DAYS + 1 }, (_, idx) => {
              const stepDays = SEASONAL_COUNTDOWN_DAYS - idx;
              const isCurrent = activeSpecial.calendarDaysUntil === stepDays;
              const isPassed = activeSpecial.calendarDaysUntil < stepDays;
              return (
                <div
                  key={stepDays}
                  className={`earth-countdown-step ${isCurrent ? 'step-current' : ''} ${isPassed ? 'step-passed' : ''}`}
                >
                  <span className="earth-countdown-step-bar" />
                  <span className="earth-countdown-step-label">
                    {stepDays === 0 ? '★' : `${stepDays}d`}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="earth-next-milestone-card">
          <div className="earth-next-top">
            <span className="earth-next-label">Next Turning Point</span>
            <span className="earth-next-days">
              In {nextMilestone.calendarDaysUntil} days
            </span>
          </div>
          <div className="earth-next-title-row">
            <SeasonalIcon id={nextMilestone.id} size={16} />
            <span className="earth-next-title">{nextMilestone.label}</span>
          </div>
          <div className="earth-next-meta">
            {nextMilestone.localDateLabel} · {nextMilestone.localTimeLabel}
          </div>
          <div className="earth-next-desc">{nextMilestone.description}</div>
        </div>
      )}

      <div className="earth-milestones-list">
        {yearMilestones.map((m) => {
          const isHighlighted =
            activeSpecial?.dateKey === m.dateKey ||
            (!activeSpecial && nextMilestone.dateKey === m.dateKey);

          let statusLabel: string;
          if (m.isToday) {
            statusLabel = 'Today';
          } else if (m.calendarDaysUntil < 0) {
            statusLabel = 'Passed';
          } else if (m.calendarDaysUntil === 1) {
            statusLabel = 'Tomorrow';
          } else {
            statusLabel = `In ${m.calendarDaysUntil}d`;
          }

          return (
            <div
              key={m.dateKey}
              className={`earth-milestone-row earth-milestone-${m.status} ${isHighlighted ? 'earth-milestone-active' : ''}`}
            >
              <span className={`earth-milestone-icon earth-milestone-icon-${m.id}`}>
                <SeasonalIcon id={m.id} size={13} />
              </span>
              <span className="earth-milestone-name">{m.label}</span>
              <span className="earth-milestone-date">{m.localDateLabel}</span>
              <span className="earth-milestone-status">{statusLabel}</span>
            </div>
          );
        })}
      </div>
    </aside>
  );
}

export function WorldClockSlide({
  now,
  homeTimezone,
  clockFormat,
  theme = 'dark',
  homeLocation,
  slideDurationSeconds,
}: WorldClockSlideProps) {
  const homeOffset = getOffsetMinutes(now, homeTimezone);
  const homeZoneId = resolveUsTimeZoneId(homeTimezone);
  const homeLat = homeLocation?.latitude ?? 35;

  // Recompute astronomical states once per minute
  const minuteBucket = Math.floor(now.getTime() / 60_000);
  const { terminator, zoneDaylight, axial, milestones } = useMemo(() => {
    const sampleDate = new Date(minuteBucket * 60_000);
    const term = computeUsSolarTerminator(sampleDate);
    const daylightMap: Record<UsTimeZoneId, boolean> = {
      pacific: isUsZoneDaylight(sampleDate, 'pacific'),
      mountain: isUsZoneDaylight(sampleDate, 'mountain'),
      central: isUsZoneDaylight(sampleDate, 'central'),
      eastern: isUsZoneDaylight(sampleDate, 'eastern'),
    };
    const axialState = getEarthAxialState(sampleDate);
    const seasonal = getSeasonalMilestones(sampleDate, homeTimezone, homeLat, clockFormat);
    return {
      terminator: term,
      zoneDaylight: daylightMap,
      axial: axialState,
      milestones: seasonal,
    };
  }, [minuteBucket, homeTimezone, homeLat, clockFormat]);

  const solarStatus = getSolarStatusMeta(terminator);
  const activeSpecial = milestones.activeSpecial;
  const specialHeadline = activeSpecial
    ? formatSeasonalCountdown(activeSpecial).headline
    : null;

  return (
    <section
      className="slide-panel world-clock-slide"
      aria-label="Earth Sun Globe and US Time Zones"
    >
      <div className="slide-header">
        <div className="slide-header-left">
          <h2 className="slide-title">Earth &amp; US Time Zones</h2>
        </div>
        <div className="earth-header-pills">
          {activeSpecial && specialHeadline && (
            <span className="earth-special-header-pill">
              <Sparkles size={13} />
              <span>
                {activeSpecial.label} · {specialHeadline}
              </span>
            </span>
          )}
          <span className={`us-solar-status-pill us-solar-status-${solarStatus.icon}`}>
            {solarStatus.icon === 'sunrise' && <Sunrise size={14} />}
            {solarStatus.icon === 'sunset' && <Sunset size={14} />}
            {solarStatus.icon === 'day' && <Sun size={14} />}
            {solarStatus.icon === 'night' && <Moon size={14} />}
            <span>{solarStatus.label}</span>
          </span>
        </div>
      </div>

      {/* Digital US time zone strip above the Earth globe stage (West -> East) */}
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

      {/* Observatory stage: Axial Tilt (left) | Live Rotating Sun-Line Globe (center) | Solstices & Equinoxes (right) */}
      <div className="earth-globe-stage">
        <EarthTiltPanel axial={axial} />

        <div className="earth-globe-center">
          <EarthSunGlobe
            axial={axial}
            theme={theme}
            homeLocation={homeLocation}
            activeSpecial={activeSpecial}
            slideDurationSeconds={slideDurationSeconds}
          />
        </div>

        <SeasonalEventsPanel milestones={milestones} />
      </div>
    </section>
  );
}
