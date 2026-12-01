import { projectUsAlbersUnclamped, type UsTimeZoneId } from '../data/usTimeZoneMaps';

const DEG = Math.PI / 180;
const MS_PER_DAY = 86_400_000;
const J2000_MS = Date.UTC(2000, 0, 1, 12, 0, 0);

/** Apparent sunrise/sunset solar altitude accounting for atmospheric refraction & solar radius */
export const SUNRISE_ALTITUDE_DEG = -0.833;
const TWILIGHT_WARM_EDGE_DEG = 0.7;
const TWILIGHT_COOL_EDGE_DEG = -3.8;
const CIVIL_TWILIGHT_DEG = -5.5;

const US_LINE_MIN_LON = -126.5;
const US_LINE_MAX_LON = -65.5;
const US_SHADOW_MIN_LON = -142;
const US_SHADOW_MAX_LON = -50;
const FULL_MAP_RECT_PATH = 'M-60,-60L1060,-60L1060,680L-60,680Z';

/** Representative geographic points (lon, lat) for each US time zone to evaluate real daylight */
export const US_ZONE_SOLAR_ANCHORS: Record<UsTimeZoneId, readonly [number, number]> = {
  pacific: [-120.5, 39.5],
  mountain: [-107.5, 39.5],
  central: [-93.5, 38.5],
  eastern: [-78.5, 38.0],
};

/** Easternmost lower-48 coastal points to determine when the next sunrise/sunset reaches the US */
const US_EAST_COAST_ANCHORS: ReadonlyArray<readonly [number, number]> = [
  [-66.95, 44.81], // Eastport, ME
  [-70.0, 41.7], // Cape Cod, MA
  [-75.53, 35.22], // Cape Hatteras, NC
  [-80.13, 25.79], // Miami Beach, FL
];

export interface SubsolarPoint {
  latitude: number;
  longitude: number;
}

export type UsSolarPhase = 'sunrise' | 'sunset' | 'all-day' | 'all-night';

export interface UsSolarTerminator {
  phase: UsSolarPhase;
  subsolar: SubsolarPoint;
  /** True when the apparent sunrise/sunset curve itself intersects the lower 48 */
  isLineOverUs: boolean;
  /** Open SVG path tracing the exact sunrise/sunset sun line across Albers USA space */
  sunLinePath: string | null;
  /** Closed SVG polygon covering the full night side starting at the apparent terminator */
  nightPath: string | null;
  /** Closed SVG polygon covering astronomical/civil night (beyond -6° solar altitude) */
  deepNightPath: string | null;
  /** Closed SVG ribbon along the golden-to-twilight horizon band */
  twilightBandPath: string | null;
  /** Anchor point along the visible sun line for a subtle sun glyph, if inside the lower 48 */
  sunMarkerPoint: readonly [number, number] | null;
  /** Minutes until the next sunrise or sunset reaches the East Coast (when phase is all-day or all-night) */
  nextCrossingMinutes: number | null;
  /** Which crossing is coming next when phase is all-day or all-night */
  nextCrossingType: 'sunrise' | 'sunset' | null;
}

function mod360(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/** Normalize longitude to (-180, 180] */
export function normalizeLongitude(deg: number): number {
  const m = mod360(deg + 180) - 180;
  return m <= -180 ? m + 360 : m;
}

/**
 * Compute the subsolar point (where the Sun is directly overhead) using
 * USNO/NOAA low-precision solar coordinates (accurate to ~0.01° / ~1 min).
 */
export function getSubsolarPoint(date: Date): SubsolarPoint {
  const d = (date.getTime() - J2000_MS) / MS_PER_DAY;
  const meanLon = mod360(280.46 + 0.9856474 * d);
  const meanAnomaly = mod360(357.528 + 0.9856003 * d);
  const gRad = meanAnomaly * DEG;

  const eclipticLon = meanLon + 1.915 * Math.sin(gRad) + 0.02 * Math.sin(2 * gRad);
  const obliquity = 23.439 - 0.0000004 * d;

  const lambdaRad = eclipticLon * DEG;
  const epsRad = obliquity * DEG;

  const sinDecl = Math.sin(epsRad) * Math.sin(lambdaRad);
  const declDeg = Math.asin(Math.max(-1, Math.min(1, sinDecl))) / DEG;

  const raDeg = mod360(
    Math.atan2(Math.cos(epsRad) * Math.sin(lambdaRad), Math.cos(lambdaRad)) / DEG
  );
  const gmstDeg = mod360(280.46061837 + 360.98564736629 * d);
  const subsolarLon = normalizeLongitude(raDeg - gmstDeg);

  return {
    latitude: declDeg,
    longitude: subsolarLon,
  };
}

/** Compute the Sun's altitude above the horizon in degrees at (lon, lat) for a given Date. */
export function getSolarAltitudeDeg(date: Date, lon: number, lat: number): number {
  const subsolar = getSubsolarPoint(date);
  return getSolarAltitudeFromSubsolar(subsolar, lon, lat);
}

function getSolarAltitudeFromSubsolar(
  subsolar: SubsolarPoint,
  lon: number,
  lat: number
): number {
  const latRad = lat * DEG;
  const declRad = subsolar.latitude * DEG;
  const hourAngleRad = normalizeLongitude(lon - subsolar.longitude) * DEG;
  const sinAlt =
    Math.sin(latRad) * Math.sin(declRad) +
    Math.cos(latRad) * Math.cos(declRad) * Math.cos(hourAngleRad);
  return Math.asin(Math.max(-1, Math.min(1, sinAlt))) / DEG;
}

/** Check whether a representative point in a US time zone is currently in daylight. */
export function isUsZoneDaylight(date: Date, zoneId: UsTimeZoneId): boolean {
  const [lon, lat] = US_ZONE_SOLAR_ANCHORS[zoneId];
  return getSolarAltitudeDeg(date, lon, lat) >= SUNRISE_ALTITUDE_DEG;
}

interface SampledTerminator {
  points: Array<{ lon: number; lat: number; x: number; y: number }>;
  usMinLon: number;
  usMaxLon: number;
}

function sampleTerminatorCurve(
  subsolar: SubsolarPoint,
  side: 'sunrise' | 'sunset',
  elevDeg: number
): SampledTerminator {
  const declRad = subsolar.latitude * DEG;
  const sinElev = Math.sin(elevDeg * DEG);
  const points: Array<{ lon: number; lat: number; x: number; y: number }> = [];
  let usMinLon = Infinity;
  let usMaxLon = -Infinity;

  // Sample North -> South across an extended latitude range so curves extend past US borders
  for (let lat = 56; lat >= 14; lat -= 1) {
    const latRad = lat * DEG;
    const denom = Math.cos(latRad) * Math.cos(declRad);
    if (Math.abs(denom) < 1e-6) continue;
    const cosH = (sinElev - Math.sin(latRad) * Math.sin(declRad)) / denom;
    if (cosH <= -1 || cosH >= 1) continue;

    const hDeg = Math.acos(cosH) / DEG;
    const lon = normalizeLongitude(
      side === 'sunrise' ? subsolar.longitude - hDeg : subsolar.longitude + hDeg
    );

    const projected = projectUsAlbersUnclamped(lon, lat);
    if (!projected) continue;

    points.push({
      lon,
      lat,
      x: projected[0],
      y: projected[1],
    });

    if (lat >= 24 && lat <= 50) {
      if (lon < usMinLon) usMinLon = lon;
      if (lon > usMaxLon) usMaxLon = lon;
    }
  }

  return { points, usMinLon, usMaxLon };
}

function formatCoord(n: number): string {
  return n.toFixed(1);
}

function buildOpenPath(points: ReadonlyArray<{ x: number; y: number }>): string | null {
  if (points.length < 2) return null;
  return points
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${formatCoord(p.x)},${formatCoord(p.y)}`)
    .join('');
}

function buildNightPolygonPath(
  points: ReadonlyArray<{ x: number; y: number }>,
  side: 'sunrise' | 'sunset'
): string | null {
  const open = buildOpenPath(points);
  if (!open) return null;
  // Sunrise: night is to the WEST (far left). Sunset: night is to the EAST (far right).
  const farX = side === 'sunrise' ? -700 : 1700;
  return `${open}L${farX},920L${farX},-420Z`;
}

function buildRibbonPath(
  edgeA: ReadonlyArray<{ x: number; y: number }>,
  edgeB: ReadonlyArray<{ x: number; y: number }>
): string | null {
  if (edgeA.length < 2 || edgeB.length < 2) return null;
  const forward = edgeA
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${formatCoord(p.x)},${formatCoord(p.y)}`)
    .join('');
  const backward = [...edgeB]
    .reverse()
    .map((p) => `L${formatCoord(p.x)},${formatCoord(p.y)}`)
    .join('');
  return `${forward}${backward}Z`;
}

function overlapsRange(minVal: number, maxVal: number, rangeMin: number, rangeMax: number): boolean {
  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) return false;
  return maxVal >= rangeMin && minVal <= rangeMax;
}

function pickSunMarkerPoint(
  points: ReadonlyArray<{ lon: number; lat: number; x: number; y: number }>
): readonly [number, number] | null {
  // Prefer a point inside the heart of the contiguous US around 38°-40°N
  const insideUs = points.filter(
    (p) => p.lon >= -123.5 && p.lon <= -68.5 && p.lat >= 27 && p.lat <= 47 && p.x >= 55 && p.x <= 920 && p.y >= 65 && p.y <= 520
  );
  if (insideUs.length === 0) return null;

  let best = insideUs[0];
  let bestDist = Math.abs(best.lat - 39);
  for (const p of insideUs) {
    const dist = Math.abs(p.lat - 39);
    if (dist < bestDist) {
      best = p;
      bestDist = dist;
    }
  }
  return [best.x, best.y];
}

/**
 * Find how many minutes from `date` until the earliest East Coast anchor crosses
 * the sunrise or sunset horizon.
 */
function findMinutesUntilNextEastCoastCrossing(
  date: Date,
  target: 'sunrise' | 'sunset'
): number | null {
  const baseMs = date.getTime();
  const maxMinutes = 20 * 60;
  const stepMin = 10;

  let earliestMin: number | null = null;

  for (const [lon, lat] of US_EAST_COAST_ANCHORS) {
    let prevAlt = getSolarAltitudeDeg(date, lon, lat);
    for (let m = stepMin; m <= maxMinutes; m += stepMin) {
      if (earliestMin !== null && m - stepMin > earliestMin) break;
      const alt = getSolarAltitudeDeg(new Date(baseMs + m * 60_000), lon, lat);
      const crossed =
        target === 'sunrise'
          ? prevAlt < SUNRISE_ALTITUDE_DEG && alt >= SUNRISE_ALTITUDE_DEG
          : prevAlt >= SUNRISE_ALTITUDE_DEG && alt < SUNRISE_ALTITUDE_DEG;

      if (crossed) {
        // Binary refine to ~1 minute precision
        let lo = m - stepMin;
        let hi = m;
        for (let iter = 0; iter < 5; iter += 1) {
          const mid = (lo + hi) / 2;
          const midAlt = getSolarAltitudeDeg(new Date(baseMs + mid * 60_000), lon, lat);
          const stillBefore =
            target === 'sunrise'
              ? midAlt < SUNRISE_ALTITUDE_DEG
              : midAlt >= SUNRISE_ALTITUDE_DEG;
          if (stillBefore) {
            lo = mid;
          } else {
            hi = mid;
          }
        }
        const refined = Math.max(1, Math.round((lo + hi) / 2));
        if (earliestMin === null || refined < earliestMin) {
          earliestMin = refined;
        }
        break;
      }
      prevAlt = alt;
    }
  }

  return earliestMin;
}

/**
 * Compute the solar terminator geometry and day/night state over the contiguous lower 48 US states
 * in Albers USA 975x610 SVG coordinates.
 */
export function computeUsSolarTerminator(date: Date): UsSolarTerminator {
  const subsolar = getSubsolarPoint(date);

  const sunriseMain = sampleTerminatorCurve(subsolar, 'sunrise', SUNRISE_ALTITUDE_DEG);
  const sunsetMain = sampleTerminatorCurve(subsolar, 'sunset', SUNRISE_ALTITUDE_DEG);

  const sunriseInShadowWindow = overlapsRange(
    sunriseMain.usMinLon,
    sunriseMain.usMaxLon,
    US_SHADOW_MIN_LON,
    US_SHADOW_MAX_LON
  );
  const sunsetInShadowWindow = overlapsRange(
    sunsetMain.usMinLon,
    sunsetMain.usMaxLon,
    US_SHADOW_MIN_LON,
    US_SHADOW_MAX_LON
  );

  // At US latitudes, sunrise and sunset are always >= 125° apart, so at most one can be near the lower 48
  if (sunriseInShadowWindow || sunsetInShadowWindow) {
    const side: 'sunrise' | 'sunset' = sunriseInShadowWindow ? 'sunrise' : 'sunset';
    const main = side === 'sunrise' ? sunriseMain : sunsetMain;
    const warmEdge = sampleTerminatorCurve(subsolar, side, TWILIGHT_WARM_EDGE_DEG);
    const coolEdge = sampleTerminatorCurve(subsolar, side, TWILIGHT_COOL_EDGE_DEG);
    const civilEdge = sampleTerminatorCurve(subsolar, side, CIVIL_TWILIGHT_DEG);

    const isLineOverUs = overlapsRange(
      main.usMinLon,
      main.usMaxLon,
      US_LINE_MIN_LON,
      US_LINE_MAX_LON
    );
    const isTwilightOverUs = overlapsRange(
      civilEdge.usMinLon,
      civilEdge.usMaxLon,
      US_LINE_MIN_LON,
      US_LINE_MAX_LON
    );

    if (isLineOverUs || isTwilightOverUs) {
      let nextCrossingType: 'sunrise' | 'sunset' | null = null;
      let nextCrossingMinutes: number | null = null;
      if (!isLineOverUs) {
        // Sunrise twilight approaching East Coast -> sunrise arrives soon;
        // Sunset twilight fading off West Coast -> next event is sunrise on East Coast.
        nextCrossingType = 'sunrise';
        nextCrossingMinutes = findMinutesUntilNextEastCoastCrossing(date, 'sunrise');
      }

      return {
        phase: side,
        subsolar,
        isLineOverUs,
        sunLinePath: isLineOverUs ? buildOpenPath(main.points) : null,
        nightPath: buildNightPolygonPath(main.points, side),
        deepNightPath: buildNightPolygonPath(civilEdge.points, side),
        twilightBandPath: buildRibbonPath(warmEdge.points, coolEdge.points),
        sunMarkerPoint: isLineOverUs ? pickSunMarkerPoint(main.points) : null,
        nextCrossingMinutes,
        nextCrossingType,
      };
    }
  }

  // Neither terminator is near the lower 48 -> check geographic center of lower 48 (Kansas)
  const centerAlt = getSolarAltitudeFromSubsolar(subsolar, -96, 39);
  if (centerAlt >= SUNRISE_ALTITUDE_DEG) {
    return {
      phase: 'all-day',
      subsolar,
      isLineOverUs: false,
      sunLinePath: null,
      nightPath: null,
      deepNightPath: null,
      twilightBandPath: null,
      sunMarkerPoint: null,
      nextCrossingMinutes: findMinutesUntilNextEastCoastCrossing(date, 'sunset'),
      nextCrossingType: 'sunset',
    };
  }

  return {
    phase: 'all-night',
    subsolar,
    isLineOverUs: false,
    sunLinePath: null,
    nightPath: FULL_MAP_RECT_PATH,
    deepNightPath: FULL_MAP_RECT_PATH,
    twilightBandPath: null,
    sunMarkerPoint: null,
    nextCrossingMinutes: findMinutesUntilNextEastCoastCrossing(date, 'sunrise'),
    nextCrossingType: 'sunrise',
  };
}
