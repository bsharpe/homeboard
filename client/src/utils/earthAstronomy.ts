import { getDateKeyInTimeZone, parseDateKey } from './date';
import { getEquinoxSolsticeInstants } from './holidays';
import {
  getSubsolarPoint,
  SUNRISE_ALTITUDE_DEG,
  US_ZONE_SOLAR_ANCHORS,
  type SubsolarPoint,
} from './sunTerminator';

export type Vec3 = readonly [number, number, number];

const DEG = Math.PI / 180;
const MS_PER_DAY = 86_400_000;
const J2000_MS = Date.UTC(2000, 0, 1, 12, 0, 0);

/** Number of calendar days before a solstice or equinox during which the highlight countdown is active */
export const SEASONAL_COUNTDOWN_DAYS = 5;

export type SeasonalMilestoneId =
  | 'spring-equinox'
  | 'summer-solstice'
  | 'autumn-equinox'
  | 'winter-solstice';

export interface SeasonalMilestone {
  id: SeasonalMilestoneId;
  kind: 'solstice' | 'equinox';
  label: string;
  shortLabel: string;
  description: string;
  instant: Date;
  dateKey: string;
  localDateLabel: string;
  localTimeLabel: string;
  /** Calendar day difference from today in the user's timezone (0 = today, 1 = tomorrow, <0 = passed) */
  calendarDaysUntil: number;
  /** Milliseconds from `now` to the exact astronomical instant (negative if already passed) */
  msUntil: number;
  isToday: boolean;
  /** True when calendarDaysUntil is in [0, SEASONAL_COUNTDOWN_DAYS] */
  isInCountdownWindow: boolean;
  status: 'past' | 'today' | 'countdown' | 'upcoming';
}

export interface SeasonalMilestonesSummary {
  /** Active solstice/equinox within the 5-day countdown window (including today), or null */
  activeSpecial: SeasonalMilestone | null;
  /** Nearest upcoming solstice/equinox (or today's if today is the day) */
  nextMilestone: SeasonalMilestone;
  /** All 4 seasonal turning points for the current local calendar year in chronological order */
  yearMilestones: SeasonalMilestone[];
}

export interface EarthAxialState {
  subsolar: SubsolarPoint;
  /** Apparent solar ecliptic longitude in [0, 360) where 0°=Mar Eq, 90°=Jun Sol, 180°=Sep Eq, 270°=Dec Sol */
  eclipticLonDeg: number;
  /** Earth's axial obliquity (~23.439°) */
  obliquityDeg: number;
  /** Current sunward tilt of the North Pole in degrees (= solar declination, [-23.44°, +23.44°]) */
  sunwardTiltDeg: number;
  /** Progress through the tropical year from March equinox in [0, 1) */
  orbitProgress: number;
  /** True 3D North Pole unit vector in Ecliptic frame (Sun=+X, Ecliptic North=+Y) */
  northPoleEcl: Vec3;
  /** Equatorial unit vector at (lon = subsolarLon, lat = 0°) in Ecliptic frame */
  equatorNoonEcl: Vec3;
  /** Equatorial unit vector at (lon = subsolarLon + 90°E, lat = 0°) in Ecliptic frame */
  equatorDuskEcl: Vec3;
  /** ECEF basis vectors (0° lon, 90°E lon, North Pole) expressed in Ecliptic frame */
  ecefBasisInEcl: readonly [Vec3, Vec3, Vec3];
  /** Concise human summary of polar illumination */
  polarLightLabel: string;
  /** Concise human summary of tilt direction */
  tiltDirectionLabel: string;
  /** Which latitude circle the sun is currently closest to */
  sunOverheadBand: string;
}

export interface ClippedScreenSegment {
  points: Array<readonly [number, number]>;
  enterAngle: number;
  exitAngle: number;
}

export interface ClippedHemisphereShape {
  /** Closed fully-visible ring (no limb intersections) */
  fullRing: Array<readonly [number, number]> | null;
  /** Closed loops stitched from front segments + CCW limb arcs */
  stitchedLoops: Array<Array<{ type: 'poly'; points: Array<readonly [number, number]> } | { type: 'arc'; from: number; to: number }>>;
}

function mod360(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

export function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function normalize3(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-12) return [0, 0, 0];
  return [v[0] / len, v[1] / len, v[2] / len];
}

/** Convert geographic [lonDeg, latDeg] into Earth-centered Earth-fixed unit vector */
export function lonLatToEcef(lonDeg: number, latDeg: number): Vec3 {
  const lon = lonDeg * DEG;
  const lat = latDeg * DEG;
  const cosLat = Math.cos(lat);
  return [cosLat * Math.cos(lon), cosLat * Math.sin(lon), Math.sin(lat)];
}

/**
 * Compute Earth's real-time axial tilt geometry in the Ecliptic frame
 * (+X toward Sun, +Y toward Ecliptic North, +Z right-handed).
 */
export function getEarthAxialState(date: Date): EarthAxialState {
  const d = (date.getTime() - J2000_MS) / MS_PER_DAY;
  const meanLon = mod360(280.46 + 0.9856474 * d);
  const meanAnomaly = mod360(357.528 + 0.9856003 * d);
  const gRad = meanAnomaly * DEG;

  const eclipticLonDeg = mod360(meanLon + 1.915 * Math.sin(gRad) + 0.02 * Math.sin(2 * gRad));
  const obliquityDeg = 23.439 - 0.0000004 * d;
  const subsolar = getSubsolarPoint(date);

  const lamRad = eclipticLonDeg * DEG;
  const epsRad = obliquityDeg * DEG;

  // North Pole in Ecliptic frame:
  // June Solstice (lam=90°): (+sin(eps), cos(eps), 0) -> North Pole tilts toward +X (Sun)
  // Dec Solstice (lam=270°): (-sin(eps), cos(eps), 0) -> North Pole tilts away from +X (Sun)
  const northPoleEcl: Vec3 = normalize3([
    Math.sin(epsRad) * Math.sin(lamRad),
    Math.cos(epsRad),
    -Math.sin(epsRad) * Math.cos(lamRad),
  ]);

  // Project Sun (+1, 0, 0) onto Earth's equatorial plane -> subsolar equatorial meridian
  const sunDotN = northPoleEcl[0];
  const equatorNoonEcl: Vec3 = normalize3([
    1 - sunDotN * northPoleEcl[0],
    -sunDotN * northPoleEcl[1],
    -sunDotN * northPoleEcl[2],
  ]);

  // 90° East of solar noon (dusk / 6 PM meridian)
  const equatorDuskEcl: Vec3 = normalize3(cross3(northPoleEcl, equatorNoonEcl));

  // Build ECEF basis vectors (lon=0°, lon=90°E, North Pole) in Ecliptic space
  // For any lon, deltaLon = lon - subsolarLon:
  //   P(lon, 0) = cos(deltaLon)*equatorNoonEcl + sin(deltaLon)*equatorDuskEcl
  const sLonRad = subsolar.longitude * DEG;
  const cosNegS = Math.cos(-sLonRad);
  const sinNegS = Math.sin(-sLonRad);
  const cos90MinusS = Math.cos(Math.PI / 2 - sLonRad);
  const sin90MinusS = Math.sin(Math.PI / 2 - sLonRad);

  const ecefXInEcl: Vec3 = [
    cosNegS * equatorNoonEcl[0] + sinNegS * equatorDuskEcl[0],
    cosNegS * equatorNoonEcl[1] + sinNegS * equatorDuskEcl[1],
    cosNegS * equatorNoonEcl[2] + sinNegS * equatorDuskEcl[2],
  ];
  const ecefYInEcl: Vec3 = [
    cos90MinusS * equatorNoonEcl[0] + sin90MinusS * equatorDuskEcl[0],
    cos90MinusS * equatorNoonEcl[1] + sin90MinusS * equatorDuskEcl[1],
    cos90MinusS * equatorNoonEcl[2] + sin90MinusS * equatorDuskEcl[2],
  ];

  const sunwardTiltDeg = subsolar.latitude;
  const absTilt = Math.abs(sunwardTiltDeg);

  let polarLightLabel: string;
  let tiltDirectionLabel: string;
  if (absTilt < 1.5) {
    polarLightLabel = 'Balanced poles · ~12h day worldwide';
    tiltDirectionLabel = 'Axis perpendicular to Sun';
  } else if (sunwardTiltDeg > 0) {
    polarLightLabel = 'Arctic 24h daylight · Antarctic night';
    tiltDirectionLabel = 'North Pole tilted toward Sun';
  } else {
    polarLightLabel = 'Antarctic 24h daylight · Arctic night';
    tiltDirectionLabel = 'North Pole tilted away from Sun';
  }

  let sunOverheadBand: string;
  if (absTilt < 2.2) {
    sunOverheadBand = 'Near the Equator';
  } else if (sunwardTiltDeg >= 21.5) {
    sunOverheadBand = 'Near Tropic of Cancer';
  } else if (sunwardTiltDeg <= -21.5) {
    sunOverheadBand = 'Near Tropic of Capricorn';
  } else if (sunwardTiltDeg > 0) {
    sunOverheadBand = 'Northern Tropics';
  } else {
    sunOverheadBand = 'Southern Tropics';
  }

  return {
    subsolar,
    eclipticLonDeg,
    obliquityDeg,
    sunwardTiltDeg,
    orbitProgress: eclipticLonDeg / 360,
    northPoleEcl,
    equatorNoonEcl,
    equatorDuskEcl,
    ecefBasisInEcl: [ecefXInEcl, ecefYInEcl, northPoleEcl],
    polarLightLabel,
    tiltDirectionLabel,
    sunOverheadBand,
  };
}

/** Camera azimuth placing the apparent sunrise terminator line down the center of the globe */
export const SUNRISE_TERMINATOR_AZIMUTH_RAD = Math.PI / 2 - SUNRISE_ALTITUDE_DEG * DEG;

/** Gentle observatory base rotation speed (~3.2°/sec) */
const BASE_SWEEP_RAD_PER_SEC = 3.2 * DEG;
/** Cap sweep duration when no slide display duration is provided */
const MAX_UNBOUNDED_SWEEP_SEC = 36;

export type GlobeSweepTarget = 'eastern' | 'pacific' | 'sunrise';

export interface GlobeRotationSweep {
  startTarget: 'eastern' | 'sunrise';
  endTarget: 'pacific' | 'sunrise';
  startAlpha: number;
  endAlpha: number;
  /** Positive forward (West -> East) angular sweep in radians */
  sweepRad: number;
}

export interface GlobeSweepTiming {
  startDwellSec: number;
  sweepDurationSec: number;
  endDwellSec: number;
}

/**
 * Compute camera azimuth in the ecliptic plane that places `targetLonDeg` at the front center
 * of the globe. Increasing azimuth over time orbits clockwise viewed from +Y, making Earth
 * rotate smoothly West -> East (left to right on screen).
 */
export function getCameraAzimuthForLon(axial: EarthAxialState, targetLonDeg: number): number {
  const deltaRad = (targetLonDeg - axial.subsolar.longitude) * DEG;
  const cosD = Math.cos(deltaRad);
  const sinD = Math.sin(deltaRad);
  const tx = cosD * axial.equatorNoonEcl[0] + sinD * axial.equatorDuskEcl[0];
  const tz = cosD * axial.equatorNoonEcl[2] + sinD * axial.equatorDuskEcl[2];
  return Math.atan2(tz, tx);
}

/**
 * Compute camera azimuth in the ecliptic plane that places a specific geographic `(lonDeg, latDeg)`
 * horizontally centered (`camX = 0`, `camZ > 0`) on the front hemisphere, accounting for axial tilt.
 */
export function getCameraAzimuthForLonLat(
  axial: EarthAxialState,
  lonDeg: number,
  latDeg: number
): number {
  const ecef = lonLatToEcef(lonDeg, latDeg);
  const [ex, ey, ez] = axial.ecefBasisInEcl;
  const eclX = ecef[0] * ex[0] + ecef[1] * ey[0] + ecef[2] * ez[0];
  const eclZ = ecef[0] * ex[2] + ecef[1] * ey[2] + ecef[2] * ez[2];
  return wrapTwoPi(Math.atan2(eclZ, eclX));
}

/** Resolve the camera azimuth that centers a US time zone anchor or the live sunrise terminator */
export function getGlobeTargetAzimuth(
  axial: EarthAxialState,
  target: GlobeSweepTarget
): number {
  if (target === 'sunrise') {
    return SUNRISE_TERMINATOR_AZIMUTH_RAD;
  }
  const [lon, lat] = US_ZONE_SOLAR_ANCHORS[target];
  return getCameraAzimuthForLonLat(axial, lon, lat);
}

/**
 * Compute the globe's forward (West -> East) camera azimuth sweep covering the US time zones
 * (Eastern -> Pacific) and the live Sunrise terminator:
 * - Sunrise between Eastern and Pacific: start at Eastern, rotate until Pacific.
 * - Sunrise past Pacific (closer to Pacific than Eastern): start at Eastern, rotate past Pacific until Sunrise.
 * - Sunrise approaching Eastern (closer to Eastern than Pacific): start at Sunrise, rotate through Eastern until Pacific.
 */
export function getUsSunriseGlobeSweep(axial: EarthAxialState): GlobeRotationSweep {
  const easternAlpha = getGlobeTargetAzimuth(axial, 'eastern');
  const pacificAlpha = getGlobeTargetAzimuth(axial, 'pacific');
  const sunriseAlpha = getGlobeTargetAzimuth(axial, 'sunrise');

  const usSpan = wrapTwoPi(pacificAlpha - easternAlpha);
  const easternToSunrise = wrapTwoPi(sunriseAlpha - easternAlpha);

  if (easternToSunrise <= usSpan) {
    return {
      startTarget: 'eastern',
      endTarget: 'pacific',
      startAlpha: easternAlpha,
      endAlpha: pacificAlpha,
      sweepRad: usSpan,
    };
  }

  const pacificToSunrise = wrapTwoPi(sunriseAlpha - pacificAlpha);
  const sunriseToEastern = wrapTwoPi(easternAlpha - sunriseAlpha);

  if (sunriseToEastern < pacificToSunrise) {
    return {
      startTarget: 'sunrise',
      endTarget: 'pacific',
      startAlpha: sunriseAlpha,
      endAlpha: pacificAlpha,
      sweepRad: wrapTwoPi(pacificAlpha - sunriseAlpha),
    };
  }

  return {
    startTarget: 'eastern',
    endTarget: 'sunrise',
    startAlpha: easternAlpha,
    endAlpha: sunriseAlpha,
    sweepRad: easternToSunrise,
  };
}

/**
 * Compute start/end dwell pauses and rotation duration so short US sweeps preserve the gentle
 * ~3.2°/sec observatory pace while wider sweeps to/from Sunrise finish cleanly before the slide rotates.
 */
export function computeGlobeSweepTiming(
  sweepRad: number,
  slideDurationSeconds?: number
): GlobeSweepTiming {
  const safeSweepRad = Math.max(0, sweepRad);
  const naturalDurationSec = safeSweepRad / BASE_SWEEP_RAD_PER_SEC;

  if (slideDurationSeconds !== undefined && Number.isFinite(slideDurationSeconds) && slideDurationSeconds > 0) {
    const startDwellSec = Math.min(1.2, slideDurationSeconds * 0.08);
    const endDwellSec = Math.min(2.5, slideDurationSeconds * 0.14);
    const maxSweepBudgetSec = Math.max(3, slideDurationSeconds - startDwellSec - endDwellSec);
    return {
      startDwellSec,
      sweepDurationSec: Math.min(naturalDurationSec, maxSweepBudgetSec),
      endDwellSec,
    };
  }

  return {
    startDwellSec: 1.2,
    sweepDurationSec: Math.min(naturalDurationSec, MAX_UNBOUNDED_SWEEP_SEC),
    endDwellSec: 2.5,
  };
}

/**
 * Evaluate the smoothly eased camera azimuth along a forward (West -> East) sweep from
 * `startTarget` to `endTarget`, holding at the start during `startDwellSec` and resting
 * at `endTarget` once the rotation completes.
 */
export function evaluateGlobeSweepAzimuth(
  axial: EarthAxialState,
  startTarget: 'eastern' | 'sunrise',
  endTarget: 'pacific' | 'sunrise',
  elapsedSec: number,
  timing: GlobeSweepTiming
): number {
  const startAlpha = getGlobeTargetAzimuth(axial, startTarget);
  const endAlpha = getGlobeTargetAzimuth(axial, endTarget);

  if (elapsedSec <= timing.startDwellSec || timing.sweepDurationSec <= 0) {
    return startAlpha;
  }

  const moveSec = elapsedSec - timing.startDwellSec;
  if (moveSec >= timing.sweepDurationSec) {
    return endAlpha;
  }

  const linearT = moveSec / timing.sweepDurationSec;
  const easedT = 0.5 - 0.5 * Math.cos(Math.PI * linearT);
  const sweepRad = wrapTwoPi(endAlpha - startAlpha);
  return wrapTwoPi(startAlpha + sweepRad * easedT);
}

/**
 * Build a 3x3 row-major matrix transforming ECEF unit vectors directly into Camera space
 * (camX = right, camY = up, camZ = toward viewer) for an ecliptic camera at azimuth `alphaRad`.
 */
export function buildEcefToCameraMatrix(
  axial: EarthAxialState,
  alphaRad: number
): readonly [number, number, number, number, number, number, number, number, number] {
  const cosA = Math.cos(alphaRad);
  const sinA = Math.sin(alphaRad);
  // Camera Right R = (sinA, 0, -cosA)
  // Camera Up    U = (0, 1, 0)
  // Camera View  V = (cosA, 0, sinA)
  const [ex, ey, ez] = axial.ecefBasisInEcl;
  return [
    ex[0] * sinA - ex[2] * cosA,
    ey[0] * sinA - ey[2] * cosA,
    ez[0] * sinA - ez[2] * cosA,

    ex[1],
    ey[1],
    ez[1],

    ex[0] * cosA + ex[2] * sinA,
    ey[0] * cosA + ey[2] * sinA,
    ez[0] * cosA + ez[2] * sinA,
  ];
}

/** Sun direction vector in Camera space for ecliptic camera azimuth `alphaRad` */
export function getSunDirectionInCamera(alphaRad: number): Vec3 {
  // Sun in ecliptic space is (1, 0, 0).
  // R = (sinA, 0, -cosA), U = (0, 1, 0), V = (cosA, 0, sinA)
  return [Math.sin(alphaRad), 0, Math.cos(alphaRad)];
}

/** Project an Ecliptic-space vector into Camera space for azimuth `alphaRad` */
export function eclipticToCamera(v: Vec3, alphaRad: number): Vec3 {
  const cosA = Math.cos(alphaRad);
  const sinA = Math.sin(alphaRad);
  return [
    v[0] * sinA - v[2] * cosA,
    v[1],
    v[0] * cosA + v[2] * sinA,
  ];
}

/** Normalize angle to [0, 2π) */
function wrapTwoPi(rad: number): number {
  const twoPi = Math.PI * 2;
  return ((rad % twoPi) + twoPi) % twoPi;
}

/**
 * Exact orthographic front-hemisphere (z >= 0) clipper for a closed CCW spherical ring
 * expressed in camera-space unit vectors `(x, y, z)`.
 *
 * Returns either a single closed front ring (when completely visible) or stitched closed
 * loops combining front polylines with counter-clockwise circular limb arcs (in canvas angle space).
 */
export function clipCameraRingToHemisphere(
  camPts: ReadonlyArray<Vec3>,
  cx: number,
  cy: number,
  radius: number
): ClippedHemisphereShape | null {
  const n = camPts.length;
  if (n < 3) return null;

  let anyFront = false;
  let allFront = true;
  for (let i = 0; i < n; i++) {
    if (camPts[i][2] >= 0) {
      anyFront = true;
    } else {
      allFront = false;
    }
  }

  if (!anyFront) return null;

  if (allFront) {
    const ring: Array<readonly [number, number]> = new Array(n);
    for (let i = 0; i < n; i++) {
      ring[i] = [cx + camPts[i][0] * radius, cy - camPts[i][1] * radius];
    }
    return { fullRing: ring, stitchedLoops: [] };
  }

  // Find a starting index that is behind the limb (z < 0) so we walk cleanly from entry -> exit
  let startIdx = 0;
  for (let i = 0; i < n; i++) {
    if (camPts[i][2] < 0) {
      startIdx = i;
      break;
    }
  }

  const segments: ClippedScreenSegment[] = [];
  let currentPts: Array<readonly [number, number]> | null = null;
  let currentEnterAngle = 0;

  for (let step = 0; step < n; step++) {
    const a = camPts[(startIdx + step) % n];
    const b = camPts[(startIdx + step + 1) % n];
    const aFront = a[2] >= 0;
    const bFront = b[2] >= 0;

    if (!aFront && bFront) {
      // Entering front hemisphere
      const t = a[2] / (a[2] - b[2]);
      const ix = a[0] + t * (b[0] - a[0]);
      const iy = a[1] + t * (b[1] - a[1]);
      const len = Math.hypot(ix, iy) || 1;
      const nx = ix / len;
      const ny = iy / len;
      currentEnterAngle = Math.atan2(-ny, nx);
      currentPts = [
        [cx + nx * radius, cy - ny * radius],
        [cx + b[0] * radius, cy - b[1] * radius],
      ];
    } else if (aFront && bFront && currentPts) {
      currentPts.push([cx + b[0] * radius, cy - b[1] * radius]);
    } else if (aFront && !bFront && currentPts) {
      // Exiting front hemisphere
      const t = a[2] / (a[2] - b[2]);
      const ix = a[0] + t * (b[0] - a[0]);
      const iy = a[1] + t * (b[1] - a[1]);
      const len = Math.hypot(ix, iy) || 1;
      const nx = ix / len;
      const ny = iy / len;
      const exitAngle = Math.atan2(-ny, nx);
      currentPts.push([cx + nx * radius, cy - ny * radius]);
      segments.push({
        points: currentPts,
        enterAngle: currentEnterAngle,
        exitAngle,
      });
      currentPts = null;
    }
  }

  if (segments.length === 0) return null;

  // For CCW spherical exterior rings, every exit connects COUNTER-CLOCKWISE in canvas space
  // (decreasing canvas angle) to the nearest entry along the limb.
  const used = new Array<boolean>(segments.length).fill(false);
  const stitchedLoops: ClippedHemisphereShape['stitchedLoops'] = [];

  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    const loop: ClippedHemisphereShape['stitchedLoops'][number] = [];
    let cur = i;
    let guard = 0;

    while (!used[cur] && guard <= segments.length) {
      guard++;
      used[cur] = true;
      const seg = segments[cur];
      loop.push({ type: 'poly', points: seg.points });

      // Find the segment whose enterAngle is encountered FIRST going CCW (decreasing angle) from seg.exitAngle
      let bestNext = cur;
      let bestDelta = Infinity;
      for (let j = 0; j < segments.length; j++) {
        // CCW angular distance from exitAngle to enterAngle
        const ccwDelta = wrapTwoPi(seg.exitAngle - segments[j].enterAngle);
        const dist = ccwDelta < 1e-6 ? Math.PI * 2 : ccwDelta;
        if (dist < bestDelta) {
          bestDelta = dist;
          bestNext = j;
        }
      }

      loop.push({
        type: 'arc',
        from: seg.exitAngle,
        to: segments[bestNext].enterAngle,
      });

      cur = bestNext;
    }

    stitchedLoops.push(loop);
  }

  return { fullRing: null, stitchedLoops };
}

function diffCalendarDays(fromDateKey: string, toDateKey: string): number {
  const fromMs = parseDateKey(fromDateKey).getTime();
  const toMs = parseDateKey(toDateKey).getTime();
  return Math.round((toMs - fromMs) / MS_PER_DAY);
}

function formatMilestoneDate(instant: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      month: 'short',
      day: 'numeric',
    }).format(instant);
  } catch {
    return instant.toISOString().slice(5, 10);
  }
}

function formatMilestoneTime(
  instant: Date,
  timeZone: string,
  clockFormat: '12h' | '24h'
): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: 'numeric',
      minute: '2-digit',
      hour12: clockFormat === '12h',
      timeZoneName: 'short',
    }).format(instant);
  } catch {
    return instant.toISOString().slice(11, 16) + ' UTC';
  }
}

function buildYearMilestones(
  year: number,
  now: Date,
  todayKey: string,
  timeZone: string,
  latitude: number,
  clockFormat: '12h' | '24h'
): SeasonalMilestone[] {
  const southern = latitude < 0;
  const instants = getEquinoxSolsticeInstants(year);

  const specs: Array<{
    id: SeasonalMilestoneId;
    kind: 'solstice' | 'equinox';
    label: string;
    shortLabel: string;
    description: string;
    instant: Date;
  }> = [
    {
      id: southern ? 'autumn-equinox' : 'spring-equinox',
      kind: 'equinox',
      label: southern ? 'Autumn Equinox' : 'Spring Equinox',
      shortLabel: southern ? 'Autumn Eq.' : 'Spring Eq.',
      description: 'Equal day & night · Sun crosses Equator',
      instant: instants.marchEquinox,
    },
    {
      id: southern ? 'winter-solstice' : 'summer-solstice',
      kind: 'solstice',
      label: southern ? 'Winter Solstice' : 'Summer Solstice',
      shortLabel: southern ? 'Winter Sol.' : 'Summer Sol.',
      description: southern
        ? 'Shortest day · Sun over Tropic of Cancer'
        : 'Longest day · Sun over Tropic of Cancer',
      instant: instants.juneSolstice,
    },
    {
      id: southern ? 'spring-equinox' : 'autumn-equinox',
      kind: 'equinox',
      label: southern ? 'Spring Equinox' : 'Autumn Equinox',
      shortLabel: southern ? 'Spring Eq.' : 'Autumn Eq.',
      description: 'Equal day & night · Sun crosses Equator',
      instant: instants.septemberEquinox,
    },
    {
      id: southern ? 'summer-solstice' : 'winter-solstice',
      kind: 'solstice',
      label: southern ? 'Summer Solstice' : 'Winter Solstice',
      shortLabel: southern ? 'Summer Sol.' : 'Winter Sol.',
      description: southern
        ? 'Longest day · Sun over Tropic of Capricorn'
        : 'Shortest day · Sun over Tropic of Capricorn',
      instant: instants.decemberSolstice,
    },
  ];

  return specs.map((spec) => {
    const dateKey = getDateKeyInTimeZone(spec.instant, timeZone);
    const calendarDaysUntil = diffCalendarDays(todayKey, dateKey);
    const msUntil = spec.instant.getTime() - now.getTime();
    const isToday = calendarDaysUntil === 0;
    const isInCountdownWindow =
      calendarDaysUntil >= 0 && calendarDaysUntil <= SEASONAL_COUNTDOWN_DAYS;

    let status: SeasonalMilestone['status'];
    if (isToday) {
      status = 'today';
    } else if (calendarDaysUntil < 0) {
      status = 'past';
    } else if (isInCountdownWindow) {
      status = 'countdown';
    } else {
      status = 'upcoming';
    }

    return {
      ...spec,
      dateKey,
      localDateLabel: formatMilestoneDate(spec.instant, timeZone),
      localTimeLabel: formatMilestoneTime(spec.instant, timeZone, clockFormat),
      calendarDaysUntil,
      msUntil,
      isToday,
      isInCountdownWindow,
      status,
    };
  });
}

/**
 * Compute solstice and equinox milestones for the user's hemisphere & timezone,
 * including the 5-day highlight countdown window for each seasonal turning point.
 */
export function getSeasonalMilestones(
  now: Date,
  timeZone: string,
  latitude = 35,
  clockFormat: '12h' | '24h' = '12h'
): SeasonalMilestonesSummary {
  const todayKey = getDateKeyInTimeZone(now, timeZone);
  const currentYear = Number(todayKey.slice(0, 4));

  const yearMilestones = buildYearMilestones(
    currentYear,
    now,
    todayKey,
    timeZone,
    latitude,
    clockFormat
  );
  const nextYearMilestones = buildYearMilestones(
    currentYear + 1,
    now,
    todayKey,
    timeZone,
    latitude,
    clockFormat
  );

  const combined = [...yearMilestones, ...nextYearMilestones];
  const nextMilestone =
    combined.find((m) => m.calendarDaysUntil >= 0) ?? nextYearMilestones[0];

  const activeSpecial =
    combined.find((m) => m.isInCountdownWindow) ?? null;

  return {
    activeSpecial,
    nextMilestone,
    yearMilestones,
  };
}

/** Format a compact countdown readout for a solstice/equinox highlight */
export function formatSeasonalCountdown(milestone: SeasonalMilestone): {
  headline: string;
  detail: string;
} {
  if (milestone.isToday) {
    if (milestone.msUntil > 60_000) {
      const totalMins = Math.ceil(milestone.msUntil / 60_000);
      const h = Math.floor(totalMins / 60);
      const m = totalMins % 60;
      const inStr = h > 0 ? `${h}h ${m}m` : `${m}m`;
      return {
        headline: 'Today',
        detail: `Exact moment in ${inStr} · ${milestone.localTimeLabel}`,
      };
    }
    return {
      headline: 'Today',
      detail: `Reached at ${milestone.localTimeLabel}`,
    };
  }

  if (milestone.calendarDaysUntil === 1) {
    const hours = Math.max(1, Math.round(milestone.msUntil / 3_600_000));
    return {
      headline: 'Tomorrow',
      detail: `In ${hours}h · ${milestone.localDateLabel} at ${milestone.localTimeLabel}`,
    };
  }

  const totalHours = Math.max(1, Math.round(milestone.msUntil / 3_600_000));
  const d = Math.floor(totalHours / 24);
  const h = totalHours % 24;
  return {
    headline: `In ${milestone.calendarDaysUntil} days`,
    detail: `${d}d ${h}h · ${milestone.localDateLabel} at ${milestone.localTimeLabel}`,
  };
}
