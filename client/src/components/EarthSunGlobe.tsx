import { useEffect, useRef } from 'react';
import {
  WORLD_INLAND_SEA_RINGS,
  WORLD_LAND_RINGS,
  WORLD_NIGHT_CITIES,
} from '../data/worldLandPolygons';
import {
  buildEcefToCameraMatrix,
  clipCameraRingToHemisphere,
  computeGlobeSweepTiming,
  dot3,
  eclipticToCamera,
  evaluateGlobeSweepAzimuth,
  getSunDirectionInCamera,
  getUsSunriseGlobeSweep,
  lonLatToEcef,
  type EarthAxialState,
  type SeasonalMilestone,
  type Vec3,
} from '../utils/earthAstronomy';
import { SUNRISE_ALTITUDE_DEG } from '../utils/sunTerminator';

interface EarthSunGlobeProps {
  axial: EarthAxialState;
  theme: 'dark' | 'light';
  homeLocation?: {
    name: string;
    latitude: number;
    longitude: number;
  };
  activeSpecial?: SeasonalMilestone | null;
  slideDurationSeconds?: number;
}

interface PrecomputedRing {
  points: Vec3[];
  isPolarIce: boolean;
}

interface PrecomputedCity {
  ecef: Vec3;
  weight: number;
}

const DEG = Math.PI / 180;
/** Cap redraw cadence to ~30fps for silky motion with very low Raspberry Pi CPU usage */
const FRAME_INTERVAL_MS = 33;

// Precompute Earth-fixed 3D unit vectors once at module load
const PRECOMPUTED_LAND: readonly PrecomputedRing[] = WORLD_LAND_RINGS.map((ring) => {
  let latSum = 0;
  let lonSum = 0;
  const points = ring.map(([lon, lat]) => {
    latSum += lat;
    lonSum += lon;
    return lonLatToEcef(lon, lat);
  });
  const avgLat = latSum / ring.length;
  const avgLon = lonSum / ring.length;
  const isPolarIce =
    avgLat < -64 || (avgLat > 66 && avgLon > -74 && avgLon < -12);
  return { points, isPolarIce };
});

const PRECOMPUTED_INLAND_SEAS: readonly Vec3[][] = WORLD_INLAND_SEA_RINGS.map((ring) =>
  ring.map(([lon, lat]) => lonLatToEcef(lon, lat))
);

const PRECOMPUTED_CITIES: readonly PrecomputedCity[] = WORLD_NIGHT_CITIES.map((city) => ({
  ecef: lonLatToEcef(city.lon, city.lat),
  weight: city.weight,
}));

function buildParallelRing(latDeg: number, stepDeg = 5): Vec3[] {
  const pts: Vec3[] = [];
  for (let lon = -180; lon <= 180; lon += stepDeg) {
    pts.push(lonLatToEcef(lon, latDeg));
  }
  return pts;
}

function buildMeridianLine(lonDeg: number, stepDeg = 5): Vec3[] {
  const pts: Vec3[] = [];
  for (let lat = -85; lat <= 85; lat += stepDeg) {
    pts.push(lonLatToEcef(lonDeg, lat));
  }
  return pts;
}

const GRATICULE_PARALLELS: readonly Vec3[][] = [-60, -30, 30, 60].map((lat) =>
  buildParallelRing(lat, 6)
);
const GRATICULE_MERIDIANS: readonly Vec3[][] = Array.from({ length: 12 }, (_, idx) =>
  buildMeridianLine(-180 + idx * 30, 6)
);

const EQUATOR_RING = buildParallelRing(0, 4);
const TROPIC_CANCER_RING = buildParallelRing(23.439, 4);
const TROPIC_CAPRICORN_RING = buildParallelRing(-23.439, 4);
const ARCTIC_CIRCLE_RING = buildParallelRing(66.561, 5);
const ANTARCTIC_CIRCLE_RING = buildParallelRing(-66.561, 5);

interface GlobePalette {
  spaceGlow: string;
  sunHalo: string;
  oceanLight: string;
  oceanMid: string;
  oceanDeep: string;
  landDay: string;
  landIceDay: string;
  landStroke: string;
  graticule: string;
  equator: string;
  tropic: string;
  polarCircle: string;
  highlightCircle: string;
  nightLayers: ReadonlyArray<{ elevDeg: number; fill: string }>;
  sunriseBloom: string;
  sunriseMid: string;
  sunsetBloom: string;
  sunsetMid: string;
  sunLineCore: string;
  limbDay: string;
  limbNight: string;
  axisRod: string;
  axisRef: string;
  axisLabelBg: string;
  axisLabelText: string;
  cityGlow: string;
  cityCore: string;
  homeHalo: string;
  homeDot: string;
  homeStroke: string;
  phaseBadgeText: string;
}

function buildSmoothNightLayers(
  rgb: string,
  maxOpacity: number
): ReadonlyArray<{ elevDeg: number; fill: string }> {
  // 16 fine-grained atmospheric steps from +2.5° down to -18° for a butter-smooth terminator
  const steps = 16;
  const startElev = 2.5;
  const endElev = -18.0;
  // Total transmittance = (1 - a)^steps = 1 - maxOpacity => a = 1 - (1 - maxOpacity)^(1/steps)
  const perStepAlpha = 1 - Math.pow(1 - maxOpacity, 1 / steps);
  const layers: Array<{ elevDeg: number; fill: string }> = [];
  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1);
    // Ease slightly denser around civil/nautical twilight (-1° to -9°)
    const elevDeg = startElev + (endElev - startElev) * Math.pow(t, 1.08);
    const weight = i < 3 ? 0.65 + i * 0.14 : 1.04;
    const alpha = Math.min(0.22, perStepAlpha * weight);
    layers.push({
      elevDeg,
      fill: `rgba(${rgb}, ${alpha.toFixed(4)})`,
    });
  }
  return layers;
}

const DARK_PALETTE: GlobePalette = {
  spaceGlow: 'rgba(56, 189, 248, 0.16)',
  sunHalo: 'rgba(251, 191, 36, 0.18)',
  oceanLight: '#1d5688',
  oceanMid: '#10345a',
  oceanDeep: '#081d36',
  landDay: '#448c78',
  landIceDay: '#d8e3ee',
  landStroke: 'rgba(186, 230, 253, 0.34)',
  graticule: 'rgba(148, 163, 184, 0.13)',
  equator: 'rgba(186, 230, 253, 0.36)',
  tropic: 'rgba(251, 191, 36, 0.32)',
  polarCircle: 'rgba(147, 197, 253, 0.32)',
  highlightCircle: 'rgba(253, 224, 71, 0.85)',
  nightLayers: buildSmoothNightLayers('3, 8, 22', 0.78),
  sunriseBloom: 'rgba(251, 191, 36, 0.24)',
  sunriseMid: 'rgba(253, 224, 71, 0.46)',
  sunsetBloom: 'rgba(251, 146, 60, 0.25)',
  sunsetMid: 'rgba(253, 186, 116, 0.48)',
  sunLineCore: 'rgba(255, 251, 235, 0.94)',
  limbDay: 'rgba(125, 211, 252, 0.68)',
  limbNight: 'rgba(100, 116, 139, 0.32)',
  axisRod: 'rgba(226, 232, 240, 0.74)',
  axisRef: 'rgba(148, 163, 184, 0.3)',
  axisLabelBg: 'rgba(15, 23, 42, 0.88)',
  axisLabelText: '#f8fafc',
  cityGlow: 'rgba(251, 191, 36, 0.48)',
  cityCore: 'rgba(254, 243, 199, 0.96)',
  homeHalo: 'rgba(245, 158, 11, 0.38)',
  homeDot: '#f59e0b',
  homeStroke: '#fffbeb',
  phaseBadgeText: 'rgba(253, 230, 138, 0.86)',
};

const LIGHT_PALETTE: GlobePalette = {
  spaceGlow: 'rgba(14, 165, 233, 0.14)',
  sunHalo: 'rgba(245, 158, 11, 0.16)',
  oceanLight: '#3a86c0',
  oceanMid: '#236094',
  oceanDeep: '#164069',
  landDay: '#529b7f',
  landIceDay: '#f1f5f9',
  landStroke: 'rgba(241, 245, 249, 0.42)',
  graticule: 'rgba(241, 245, 249, 0.17)',
  equator: 'rgba(255, 255, 255, 0.45)',
  tropic: 'rgba(254, 240, 138, 0.46)',
  polarCircle: 'rgba(224, 242, 254, 0.44)',
  highlightCircle: 'rgba(250, 204, 21, 0.94)',
  nightLayers: buildSmoothNightLayers('8, 15, 34', 0.72),
  sunriseBloom: 'rgba(245, 158, 11, 0.26)',
  sunriseMid: 'rgba(251, 191, 36, 0.5)',
  sunsetBloom: 'rgba(234, 88, 12, 0.26)',
  sunsetMid: 'rgba(251, 146, 60, 0.5)',
  sunLineCore: 'rgba(255, 251, 235, 0.96)',
  limbDay: 'rgba(56, 189, 248, 0.68)',
  limbNight: 'rgba(30, 41, 59, 0.36)',
  axisRod: 'rgba(30, 41, 59, 0.72)',
  axisRef: 'rgba(71, 85, 105, 0.34)',
  axisLabelBg: 'rgba(255, 255, 255, 0.94)',
  axisLabelText: '#0f172a',
  cityGlow: 'rgba(251, 191, 36, 0.54)',
  cityCore: 'rgba(255, 251, 235, 0.98)',
  homeHalo: 'rgba(217, 119, 6, 0.38)',
  homeDot: '#f59e0b',
  homeStroke: '#ffffff',
  phaseBadgeText: 'rgba(180, 83, 9, 0.92)',
};

function transformPoint(
  m: readonly [number, number, number, number, number, number, number, number, number],
  v: Vec3
): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function drawFrontPolyline(
  ctx: CanvasRenderingContext2D,
  ecefPts: readonly Vec3[],
  mat: readonly [number, number, number, number, number, number, number, number, number],
  cx: number,
  cy: number,
  radius: number
) {
  let drawing = false;
  ctx.beginPath();
  for (let i = 0; i < ecefPts.length; i++) {
    const p = transformPoint(mat, ecefPts[i]);
    if (p[2] >= 0) {
      const sx = cx + p[0] * radius;
      const sy = cy - p[1] * radius;
      if (!drawing) {
        ctx.moveTo(sx, sy);
        drawing = true;
      } else {
        ctx.lineTo(sx, sy);
      }
    } else {
      drawing = false;
    }
  }
  ctx.stroke();
}

function drawClippedRingPath(
  ctx: CanvasRenderingContext2D,
  ecefPts: readonly Vec3[],
  mat: readonly [number, number, number, number, number, number, number, number, number],
  cx: number,
  cy: number,
  radius: number
): boolean {
  const camPts: Vec3[] = new Array(ecefPts.length);
  for (let i = 0; i < ecefPts.length; i++) {
    camPts[i] = transformPoint(mat, ecefPts[i]);
  }
  const clipped = clipCameraRingToHemisphere(camPts, cx, cy, radius);
  if (!clipped) return false;

  ctx.beginPath();
  if (clipped.fullRing) {
    const ring = clipped.fullRing;
    ctx.moveTo(ring[0][0], ring[0][1]);
    for (let i = 1; i < ring.length; i++) {
      ctx.lineTo(ring[i][0], ring[i][1]);
    }
    ctx.closePath();
    return true;
  }

  for (const loop of clipped.stitchedLoops) {
    let started = false;
    for (const part of loop) {
      if (part.type === 'poly') {
        const pts = part.points;
        if (!started) {
          ctx.moveTo(pts[0][0], pts[0][1]);
          started = true;
        } else {
          ctx.lineTo(pts[0][0], pts[0][1]);
        }
        for (let i = 1; i < pts.length; i++) {
          ctx.lineTo(pts[i][0], pts[i][1]);
        }
      } else {
        ctx.arc(cx, cy, radius, part.from, part.to, true);
      }
    }
    ctx.closePath();
  }
  return true;
}

/**
 * Compute front-hemisphere curve points along the constant solar altitude small circle
 * P · sunCam = sin(elevDeg), where sunCam = (sx, 0, sz).
 */
function sampleSolarAltitudeCurve(
  sunCam: Vec3,
  elevDeg: number,
  cx: number,
  cy: number,
  radius: number,
  steps = 72
): {
  mode: 'all-night' | 'all-day' | 'full-circle' | 'arc';
  points: Array<readonly [number, number]>;
  topAngle?: number;
  bottomAngle?: number;
} {
  const sx = sunCam[0];
  const sz = sunCam[2];
  const k = Math.sin(elevDeg * DEG);
  const r = Math.cos(elevDeg * DEG);
  const absSx = Math.abs(sx);

  if (absSx < 1e-4) {
    // Sun is essentially straight ahead (sz ≈ +1) or straight behind (sz ≈ -1)
    if (sz <= k) {
      return { mode: 'all-night', points: [] };
    }
    return { mode: 'all-day', points: [] };
  }

  // Unit vector w perpendicular to sunCam and u=(0,1,0) with w_z = |sx| > 0
  const wx = sx >= 0 ? -sz : sz;
  const mu = -(k * sz) / (r * absSx);

  if (mu >= 1) {
    return { mode: sz <= k ? 'all-night' : 'all-day', points: [] };
  }

  if (mu <= -1) {
    // Full small circle sits on the front hemisphere
    const pts: Array<readonly [number, number]> = [];
    for (let i = 0; i <= steps; i++) {
      const th = (i / steps) * Math.PI * 2;
      const x = k * sx + r * Math.sin(th) * wx;
      const y = r * Math.cos(th);
      pts.push([cx + x * radius, cy - y * radius]);
    }
    return { mode: 'full-circle', points: pts };
  }

  const th0 = Math.asin(mu);
  const th1 = Math.PI - th0;
  const pts: Array<readonly [number, number]> = [];
  for (let i = 0; i <= steps; i++) {
    const th = th0 + ((th1 - th0) * i) / steps;
    const x = k * sx + r * Math.sin(th) * wx;
    const y = r * Math.cos(th);
    pts.push([cx + x * radius, cy - y * radius]);
  }

  const topPt = pts[0];
  const botPt = pts[pts.length - 1];
  const topAngle = Math.atan2(topPt[1] - cy, topPt[0] - cx);
  const bottomAngle = Math.atan2(botPt[1] - cy, botPt[0] - cx);

  return { mode: 'arc', points: pts, topAngle, bottomAngle };
}

function fillNightCap(
  ctx: CanvasRenderingContext2D,
  sunCam: Vec3,
  elevDeg: number,
  cx: number,
  cy: number,
  radius: number,
  fillStyle: string
) {
  const sample = sampleSolarAltitudeCurve(sunCam, elevDeg, cx, cy, radius, 64);
  if (sample.mode === 'all-day') return;

  ctx.fillStyle = fillStyle;
  ctx.beginPath();
  if (sample.mode === 'all-night') {
    ctx.arc(cx, cy, radius + 1, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (sample.mode === 'full-circle') {
    // If center of disk (0,0,1) is in night (sz < k), night is OUTSIDE the small circle (evenodd)
    const k = Math.sin(elevDeg * DEG);
    if (sunCam[2] < k) {
      ctx.arc(cx, cy, radius + 1, 0, Math.PI * 2);
      const pts = sample.points;
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.closePath();
      ctx.fill('evenodd');
    } else {
      const pts = sample.points;
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.closePath();
      ctx.fill();
    }
    return;
  }

  const pts = sample.points;
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(pts[i][0], pts[i][1]);
  }
  // Close from bottom limb intersection back to top limb intersection around the night side
  // Sun on right (sx > 0) => night is on LEFT => clockwise (anticlockwise=false) from bottom (+pi/2) to top (-pi/2)
  // Sun on left  (sx < 0) => night is on RIGHT => counter-clockwise (anticlockwise=true)
  ctx.arc(
    cx,
    cy,
    radius + 0.5,
    sample.bottomAngle!,
    sample.topAngle!,
    sunCam[0] < 0
  );
  ctx.closePath();
  ctx.fill();
}

function strokeTerminatorLine(
  ctx: CanvasRenderingContext2D,
  sunCam: Vec3,
  cx: number,
  cy: number,
  radius: number,
  palette: GlobePalette
) {
  const sample = sampleSolarAltitudeCurve(
    sunCam,
    SUNRISE_ALTITUDE_DEG,
    cx,
    cy,
    radius,
    80
  );
  if (sample.points.length < 2) return;

  const isSunrise = sunCam[0] >= 0;
  const bloom = isSunrise ? palette.sunriseBloom : palette.sunsetBloom;
  const mid = isSunrise ? palette.sunriseMid : palette.sunsetMid;

  const trace = () => {
    ctx.beginPath();
    ctx.moveTo(sample.points[0][0], sample.points[0][1]);
    for (let i = 1; i < sample.points.length; i++) {
      ctx.lineTo(sample.points[i][0], sample.points[i][1]);
    }
    if (sample.mode === 'full-circle') ctx.closePath();
  };

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Soft wide atmospheric twilight glow
  trace();
  ctx.strokeStyle = bloom;
  ctx.lineWidth = Math.max(10, radius * 0.085);
  ctx.stroke();

  // Mid horizon glow
  trace();
  ctx.strokeStyle = mid;
  ctx.lineWidth = Math.max(4.5, radius * 0.032);
  ctx.stroke();

  // Crisp luminous sun-line core
  trace();
  ctx.strokeStyle = palette.sunLineCore;
  ctx.lineWidth = Math.max(1.75, radius * 0.011);
  ctx.stroke();

  ctx.restore();
}

function drawAxisSegment(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  poleCam: Vec3,
  radius: number,
  label: 'N' | 'S',
  palette: GlobePalette,
  isFrontHalf: boolean
) {
  const px = poleCam[0];
  const py = poleCam[1];
  const planarLen = Math.hypot(px, py);
  if (planarLen < 0.05) return;

  const ux = px / planarLen;
  const uy = -py / planarLen; // canvas Y-down

  // Start right at the pole surface if front-facing, or just inside the limb if behind
  const startX = isFrontHalf ? cx + px * radius : cx + ux * (radius * 0.96);
  const startY = isFrontHalf ? cy - py * radius : cy + uy * (radius * 0.96);

  // Protrude cleanly beyond the globe limb
  const outerR = radius * 1.125;
  const endX = cx + ux * outerR;
  const endY = cy + uy * outerR;

  ctx.save();
  ctx.strokeStyle = palette.axisRod;
  ctx.lineWidth = 1.6;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(startX, startY);
  ctx.lineTo(endX, endY);
  ctx.stroke();

  // Small pole anchor dot on the surface when visible
  if (isFrontHalf) {
    ctx.fillStyle = palette.axisRod;
    ctx.beginPath();
    ctx.arc(startX, startY, 2.6, 0, Math.PI * 2);
    ctx.fill();
  }

  // Crisp N / S badge at tip of axis
  const badgeR = Math.max(9.5, Math.min(12, radius * 0.056));
  const badgeX = cx + ux * (outerR + badgeR + 2);
  const badgeY = cy + uy * (outerR + badgeR + 2);

  ctx.fillStyle = palette.axisLabelBg;
  ctx.strokeStyle = palette.axisRod;
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.arc(badgeX, badgeY, badgeR, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = palette.axisLabelText;
  ctx.font = `700 ${Math.round(badgeR * 1.15)}px -apple-system, BlinkMacSystemFont, "SF Pro Display", Inter, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, badgeX, badgeY + 0.5);
  ctx.restore();
}

export function EarthSunGlobe({
  axial,
  theme,
  homeLocation,
  activeSpecial,
  slideDurationSeconds,
}: EarthSunGlobeProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Store latest reactive props in a ref so rAF loop runs smoothly without resetting the sweep
  const latestRef = useRef({ axial, theme, homeLocation, activeSpecial });
  latestRef.current = { axial, theme, homeLocation, activeSpecial };

  // Lock the sweep endpoints and timing once on mount so the globe sweeps cleanly from start -> end
  const sweepPlanRef = useRef<{
    startTarget: 'eastern' | 'sunrise';
    endTarget: 'pacific' | 'sunrise';
    timing: ReturnType<typeof computeGlobeSweepTiming>;
  } | null>(null);
  if (!sweepPlanRef.current) {
    const sweep = getUsSunriseGlobeSweep(axial);
    sweepPlanRef.current = {
      startTarget: sweep.startTarget,
      endTarget: sweep.endTarget,
      timing: computeGlobeSweepTiming(sweep.sweepRad, slideDurationSeconds),
    };
  }

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      const rect = container.getBoundingClientRect();
      width = Math.max(160, Math.floor(rect.width));
      height = Math.max(160, Math.floor(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    let lastRenderMs = 0;
    const mountMs = performance.now();

    const renderFrame = (nowMs: number) => {
      rafId = window.requestAnimationFrame(renderFrame);

      if (nowMs - lastRenderMs < FRAME_INTERVAL_MS) return;
      lastRenderMs = nowMs;

      const { axial: curAxial, theme: curTheme, homeLocation: curHome, activeSpecial: curSpecial } =
        latestRef.current;
      const palette = curTheme === 'light' ? LIGHT_PALETTE : DARK_PALETTE;
      const sweepPlan = sweepPlanRef.current!;
      const elapsedSec = reducedMotion ? 0 : Math.max(0, (nowMs - mountMs) / 1000);
      const alpha = evaluateGlobeSweepAzimuth(
        curAxial,
        sweepPlan.startTarget,
        sweepPlan.endTarget,
        elapsedSec,
        sweepPlan.timing
      );

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const cx = width / 2;
      const cy = height / 2 - 2;
      // Maximize globe prominence while keeping clean clearance for the tilted N/S axis caps
      const radius = Math.max(62, Math.min(width, height) * 0.39);

      const mat = buildEcefToCameraMatrix(curAxial, alpha);
      const sunCam = getSunDirectionInCamera(alpha);
      const northPoleCam = eclipticToCamera(curAxial.northPoleEcl, alpha);
      const southPoleCam: Vec3 = [-northPoleCam[0], -northPoleCam[1], -northPoleCam[2]];

      // 1. Ambient atmospheric & directional solar halo behind the globe
      const haloGrad = ctx.createRadialGradient(
        cx + sunCam[0] * radius * 0.45,
        cy,
        radius * 0.55,
        cx,
        cy,
        radius * 1.38
      );
      haloGrad.addColorStop(0, palette.sunHalo);
      haloGrad.addColorStop(0.55, palette.spaceGlow);
      haloGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = haloGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, radius * 1.4, 0, Math.PI * 2);
      ctx.fill();

      // 2. Vertical ecliptic-perpendicular reference plumb line (0° tilt reference)
      ctx.save();
      ctx.strokeStyle = palette.axisRef;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(cx, cy - radius * 1.18);
      ctx.lineTo(cx, cy - radius * 1.02);
      ctx.moveTo(cx, cy + radius * 1.02);
      ctx.lineTo(cx, cy + radius * 1.18);
      ctx.stroke();
      ctx.restore();

      // 3. Far-side half of Earth's tilted spin axis rod (behind the sphere)
      if (northPoleCam[2] < 0) {
        drawAxisSegment(ctx, cx, cy, northPoleCam, radius, 'N', palette, false);
      }
      if (southPoleCam[2] < 0) {
        drawAxisSegment(ctx, cx, cy, southPoleCam, radius, 'S', palette, false);
      }

      // 4. Clipped Sphere Interior
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.clip();

      // Ocean radial gradient shifted gently toward sunlit side for 3D spherical volume
      const oceanLightX = cx + sunCam[0] * radius * 0.42;
      const oceanLightY = cy - radius * 0.14;
      const oceanGrad = ctx.createRadialGradient(
        oceanLightX,
        oceanLightY,
        radius * 0.08,
        cx,
        cy,
        radius * 1.12
      );
      oceanGrad.addColorStop(0, palette.oceanLight);
      oceanGrad.addColorStop(0.58, palette.oceanMid);
      oceanGrad.addColorStop(1, palette.oceanDeep);
      ctx.fillStyle = oceanGrad;
      ctx.fillRect(cx - radius - 2, cy - radius - 2, radius * 2 + 4, radius * 2 + 4);

      // Subtle latitude/longitude graticule
      ctx.strokeStyle = palette.graticule;
      ctx.lineWidth = 0.85;
      for (const parallel of GRATICULE_PARALLELS) {
        drawFrontPolyline(ctx, parallel, mat, cx, cy, radius);
      }
      for (const meridian of GRATICULE_MERIDIANS) {
        drawFrontPolyline(ctx, meridian, mat, cx, cy, radius);
      }

      // Landmasses (Natural Earth 1:110m clipped accurately to the visible hemisphere)
      for (const land of PRECOMPUTED_LAND) {
        if (drawClippedRingPath(ctx, land.points, mat, cx, cy, radius)) {
          ctx.fillStyle = land.isPolarIce ? palette.landIceDay : palette.landDay;
          ctx.fill();
          ctx.strokeStyle = palette.landStroke;
          ctx.lineWidth = 0.75;
          ctx.stroke();
        }
      }

      // Inland seas (Caspian Sea) painted back to ocean tone
      ctx.fillStyle = palette.oceanMid;
      for (const sea of PRECOMPUTED_INLAND_SEAS) {
        if (drawClippedRingPath(ctx, sea, mat, cx, cy, radius)) {
          ctx.fill();
        }
      }

      // Astronomical latitude circles (Equator, Tropics, Arctic & Antarctic circles)
      const highlightEquator = curSpecial?.kind === 'equinox';
      const highlightCancer = curSpecial?.kind === 'solstice' && curAxial.sunwardTiltDeg > 0;
      const highlightCapricorn = curSpecial?.kind === 'solstice' && curAxial.sunwardTiltDeg < 0;

      ctx.save();
      ctx.strokeStyle = highlightEquator ? palette.highlightCircle : palette.equator;
      ctx.lineWidth = highlightEquator ? 1.5 : 1.05;
      ctx.setLineDash(highlightEquator ? [] : [5, 4]);
      drawFrontPolyline(ctx, EQUATOR_RING, mat, cx, cy, radius);

      ctx.strokeStyle = highlightCancer ? palette.highlightCircle : palette.tropic;
      ctx.lineWidth = highlightCancer ? 1.45 : 0.95;
      ctx.setLineDash([3, 4]);
      drawFrontPolyline(ctx, TROPIC_CANCER_RING, mat, cx, cy, radius);

      ctx.strokeStyle = highlightCapricorn ? palette.highlightCircle : palette.tropic;
      ctx.lineWidth = highlightCapricorn ? 1.45 : 0.95;
      drawFrontPolyline(ctx, TROPIC_CAPRICORN_RING, mat, cx, cy, radius);

      ctx.strokeStyle = palette.polarCircle;
      ctx.lineWidth = 0.95;
      ctx.setLineDash([2, 4]);
      drawFrontPolyline(ctx, ARCTIC_CIRCLE_RING, mat, cx, cy, radius);
      drawFrontPolyline(ctx, ANTARCTIC_CIRCLE_RING, mat, cx, cy, radius);
      ctx.restore();

      // Multi-band analytical day/twilight/night shadow
      for (const layer of palette.nightLayers) {
        fillNightCap(ctx, sunCam, layer.elevDeg, cx, cy, radius, layer.fill);
      }

      // Glowing city lights on the night hemisphere
      for (const city of PRECOMPUTED_CITIES) {
        const camPt = transformPoint(mat, city.ecef);
        if (camPt[2] <= 0.04) continue;
        const sunDot = dot3(camPt, sunCam);
        if (sunDot > -0.04) continue;
        const nightFactor = Math.min(1, (-sunDot - 0.04) / 0.16);
        const limbFactor = Math.min(1, camPt[2] / 0.25);
        const intensity = nightFactor * limbFactor * city.weight;
        const sx = cx + camPt[0] * radius;
        const sy = cy - camPt[1] * radius;

        ctx.save();
        ctx.globalAlpha = intensity * 0.72;
        ctx.fillStyle = palette.cityGlow;
        ctx.beginPath();
        ctx.arc(sx, sy, 2.8 + city.weight * 1.4, 0, Math.PI * 2);
        ctx.fill();

        ctx.globalAlpha = intensity * 0.95;
        ctx.fillStyle = palette.cityCore;
        ctx.beginPath();
        ctx.arc(sx, sy, 1.15, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Luminous live Sun-Line (terminator)
      strokeTerminatorLine(ctx, sunCam, cx, cy, radius, palette);

      // Subsolar zenith point reticle (where Sun is directly overhead) when visible on front hemisphere
      if (sunCam[2] > 0.12) {
        const subX = cx + sunCam[0] * radius;
        const subY = cy - sunCam[1] * radius;
        const fade = Math.min(1, (sunCam[2] - 0.12) / 0.25);
        ctx.save();
        ctx.globalAlpha = fade * 0.85;
        const sunGlow = ctx.createRadialGradient(subX, subY, 1, subX, subY, 18);
        sunGlow.addColorStop(0, 'rgba(254, 249, 195, 0.9)');
        sunGlow.addColorStop(0.35, 'rgba(251, 191, 36, 0.35)');
        sunGlow.addColorStop(1, 'rgba(251, 191, 36, 0)');
        ctx.fillStyle = sunGlow;
        ctx.beginPath();
        ctx.arc(subX, subY, 18, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = 'rgba(254, 243, 199, 0.85)';
        ctx.lineWidth = 1.15;
        ctx.beginPath();
        ctx.arc(subX, subY, 6.5, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = '#fffbeb';
        ctx.beginPath();
        ctx.arc(subX, subY, 2.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Home location pulsing beacon when on the front hemisphere
      if (curHome) {
        const homeEcef = lonLatToEcef(curHome.longitude, curHome.latitude);
        const homeCam = transformPoint(mat, homeEcef);
        if (homeCam[2] > 0.03) {
          const hx = cx + homeCam[0] * radius;
          const hy = cy - homeCam[1] * radius;
          const vis = Math.min(1, homeCam[2] / 0.2);
          const pulse = 0.5 + 0.5 * Math.sin(nowMs / 750);

          ctx.save();
          ctx.globalAlpha = vis;
          ctx.fillStyle = palette.homeHalo;
          ctx.beginPath();
          ctx.arc(hx, hy, 7 + pulse * 4.5, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = palette.homeDot;
          ctx.strokeStyle = palette.homeStroke;
          ctx.lineWidth = 1.75;
          ctx.beginPath();
          ctx.arc(hx, hy, 3.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
      }

      // Subtle 3D spherical inner vignette & atmospheric limb sheen
      const rimGrad = ctx.createRadialGradient(
        cx + sunCam[0] * radius * 0.15,
        cy,
        radius * 0.72,
        cx,
        cy,
        radius
      );
      rimGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
      rimGrad.addColorStop(0.84, 'rgba(0, 0, 0, 0.08)');
      rimGrad.addColorStop(1, 'rgba(2, 6, 23, 0.42)');
      ctx.fillStyle = rimGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore(); // end sphere clip

      // 5. Atmospheric rim stroke (brighter cyan-blue on sunlit limb, cooler on night limb)
      const limbGrad = ctx.createLinearGradient(
        cx - sunCam[0] * radius,
        cy,
        cx + sunCam[0] * radius,
        cy
      );
      limbGrad.addColorStop(0, palette.limbNight);
      limbGrad.addColorStop(0.5, palette.limbNight);
      limbGrad.addColorStop(1, palette.limbDay);
      ctx.strokeStyle = limbGrad;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.stroke();

      // 6. Front-side half of Earth's tilted spin axis rod (in front of sphere)
      if (northPoleCam[2] >= 0) {
        drawAxisSegment(ctx, cx, cy, northPoleCam, radius, 'N', palette, true);
      }
      if (southPoleCam[2] >= 0) {
        drawAxisSegment(ctx, cx, cy, southPoleCam, radius, 'S', palette, true);
      }

      // 7. Subtle directional label indicating whether the visible terminator is Sunrise or Sunset
      if (Math.abs(sunCam[0]) > 0.25 && Math.abs(sunCam[2]) < 0.88) {
        const isSunrise = sunCam[0] > 0;
        const label = isSunrise ? 'SUNRISE LINE' : 'SUNSET LINE';
        ctx.save();
        ctx.fillStyle = palette.phaseBadgeText;
        ctx.font =
          '700 10px -apple-system, BlinkMacSystemFont, "SF Pro Display", Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(label, cx, height - 4);
        ctx.restore();
      }
    };

    rafId = window.requestAnimationFrame(renderFrame);

    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, []);

  const tiltSign = axial.sunwardTiltDeg >= 0 ? 'North' : 'South';
  const tiltAbs = Math.abs(axial.sunwardTiltDeg).toFixed(1);

  return (
    <div ref={containerRef} className="earth-globe-canvas-wrap">
      <canvas
        ref={canvasRef}
        className="earth-globe-canvas"
        role="img"
        aria-label={`Rotating 3D Earth globe showing the live solar terminator sun-line and current ${tiltAbs} degree ${tiltSign} axial tilt toward the Sun`}
      />
    </div>
  );
}
