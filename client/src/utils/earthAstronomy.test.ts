import { describe, expect, it } from 'vitest';
import {
  buildEcefToCameraMatrix,
  clipCameraRingToHemisphere,
  dot3,
  formatSeasonalCountdown,
  getCameraAzimuthForLon,
  getEarthAxialState,
  getSeasonalMilestones,
  getSunDirectionInCamera,
  lonLatToEcef,
  type Vec3,
} from './earthAstronomy';

function transformEcef(
  m: readonly [number, number, number, number, number, number, number, number, number],
  v: Vec3
): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

describe('earthAstronomy', () => {
  it('computes accurate 3D axial tilt and exact subsolar alignment across seasons', () => {
    const june = getEarthAxialState(new Date('2026-06-21T18:00:00Z'));
    expect(june.sunwardTiltDeg).toBeGreaterThan(23.0);
    expect(june.sunwardTiltDeg).toBeLessThan(23.6);
    // North Pole leans toward +X (Sun)
    expect(june.northPoleEcl[0]).toBeGreaterThan(0.39);
    expect(june.polarLightLabel).toContain('Arctic 24h daylight');

    const dec = getEarthAxialState(new Date('2026-12-21T18:00:00Z'));
    expect(dec.sunwardTiltDeg).toBeLessThan(-23.0);
    expect(dec.sunwardTiltDeg).toBeGreaterThan(-23.6);
    // North Pole leans away from +X (Sun)
    expect(dec.northPoleEcl[0]).toBeLessThan(-0.39);
    expect(dec.polarLightLabel).toContain('Antarctic 24h daylight');

    const mar = getEarthAxialState(new Date('2026-03-20T15:00:00Z'));
    expect(Math.abs(mar.sunwardTiltDeg)).toBeLessThan(0.5);
    expect(mar.polarLightLabel).toContain('Balanced poles');

    // Verify subsolar geographic point maps exactly onto Sun vector in Camera space
    const alpha = 0.7;
    const mat = buildEcefToCameraMatrix(june, alpha);
    const subEcef = lonLatToEcef(june.subsolar.longitude, june.subsolar.latitude);
    const subCam = transformEcef(mat, subEcef);
    const sunCam = getSunDirectionInCamera(alpha);
    expect(dot3(subCam, sunCam)).toBeCloseTo(1.0, 4);
  });

  it('rotates Earth West-to-East (left to right on screen) as camera azimuth increases', () => {
    const axial = getEarthAxialState(new Date('2026-12-16T14:00:00Z'));
    const homeLon = -105.9;
    const alpha0 = getCameraAzimuthForLon(axial, homeLon);
    const homeEcef = lonLatToEcef(homeLon, 0);

    const mat0 = buildEcefToCameraMatrix(axial, alpha0);
    const pt0 = transformEcef(mat0, homeEcef);
    // Initially centered horizontally on the front hemisphere
    expect(Math.abs(pt0[0])).toBeLessThan(0.01);
    expect(pt0[2]).toBeGreaterThan(0.95);

    // Increasing azimuth moves the point to the RIGHT (+X)
    const mat1 = buildEcefToCameraMatrix(axial, alpha0 + 0.15);
    const pt1 = transformEcef(mat1, homeEcef);
    expect(pt1[0]).toBeGreaterThan(0.1);
  });

  it('activates the 5-day highlight countdown for solstices and equinoxes and respects hemisphere', () => {
    // 2026 Dec Solstice is Dec 21 20:50 UTC -> Dec 21 13:50 MST (America/Denver)
    const fiveDaysBefore = getSeasonalMilestones(
      new Date('2026-12-16T14:00:00Z'),
      'America/Denver',
      35.7
    );
    expect(fiveDaysBefore.activeSpecial).not.toBeNull();
    expect(fiveDaysBefore.activeSpecial?.id).toBe('winter-solstice');
    expect(fiveDaysBefore.activeSpecial?.calendarDaysUntil).toBe(5);
    expect(formatSeasonalCountdown(fiveDaysBefore.activeSpecial!).headline).toBe('In 5 days');

    // 6 days before -> outside 5-day countdown window
    const sixDaysBefore = getSeasonalMilestones(
      new Date('2026-12-15T14:00:00Z'),
      'America/Denver',
      35.7
    );
    expect(sixDaysBefore.activeSpecial).toBeNull();
    expect(sixDaysBefore.nextMilestone.id).toBe('winter-solstice');
    expect(sixDaysBefore.nextMilestone.calendarDaysUntil).toBe(6);

    // Day of solstice -> active today!
    const solsticeDay = getSeasonalMilestones(
      new Date('2026-12-21T16:00:00Z'),
      'America/Denver',
      35.7
    );
    expect(solsticeDay.activeSpecial?.isToday).toBe(true);
    expect(formatSeasonalCountdown(solsticeDay.activeSpecial!).headline).toBe('Today');

    // Day after Dec solstice -> rolls cleanly into next year's Spring Equinox
    const afterSolstice = getSeasonalMilestones(
      new Date('2026-12-22T16:00:00Z'),
      'America/Denver',
      35.7
    );
    expect(afterSolstice.activeSpecial).toBeNull();
    expect(afterSolstice.nextMilestone.id).toBe('spring-equinox');
    expect(afterSolstice.nextMilestone.dateKey.startsWith('2027-03-')).toBe(true);

    // Southern hemisphere labels December solstice as Summer Solstice
    const southern = getSeasonalMilestones(
      new Date('2026-12-18T12:00:00Z'),
      'Australia/Sydney',
      -33.9
    );
    expect(southern.activeSpecial?.id).toBe('summer-solstice');
    expect(southern.activeSpecial?.label).toBe('Summer Solstice');

    // Spring equinox countdown (2026 March Equinox is Mar 20 14:46 UTC)
    const beforeEquinox = getSeasonalMilestones(
      new Date('2026-03-19T14:00:00Z'),
      'America/Denver',
      35.7
    );
    expect(beforeEquinox.activeSpecial?.id).toBe('spring-equinox');
    expect(beforeEquinox.activeSpecial?.calendarDaysUntil).toBe(1);
    expect(formatSeasonalCountdown(beforeEquinox.activeSpecial!).headline).toBe('Tomorrow');
  });

  it('clips fully visible, fully hidden, and limb-crossing rings cleanly', () => {
    const frontRing: Vec3[] = [
      [0.1, 0.1, 0.99],
      [-0.1, 0.1, 0.99],
      [-0.1, -0.1, 0.99],
      [0.1, -0.1, 0.99],
    ];
    const clippedFront = clipCameraRingToHemisphere(frontRing, 100, 100, 50);
    expect(clippedFront?.fullRing).toHaveLength(4);
    expect(clippedFront?.stitchedLoops).toHaveLength(0);

    const backRing: Vec3[] = [
      [0.1, 0.1, -0.99],
      [-0.1, 0.1, -0.99],
      [-0.1, -0.1, -0.99],
      [0.1, -0.1, -0.99],
    ];
    expect(clipCameraRingToHemisphere(backRing, 100, 100, 50)).toBeNull();

    // Small CCW ring straddling the right limb (+1, 0, 0)
    const r = 0.3;
    const c = Math.sqrt(1 - r * r);
    const rightLimbRing: Vec3[] = [
      [c, r, 0.01], // top-front (just entered)
      [c, 0, r], // front-middle
      [c, -r, 0.01], // bottom-front (about to exit)
      [c, -r, -0.05], // bottom-back
      [c, 0, -r], // back-middle
      [c, r, -0.05], // top-back
    ];
    const clippedLimb = clipCameraRingToHemisphere(rightLimbRing, 100, 100, 50);
    expect(clippedLimb).not.toBeNull();
    expect(clippedLimb?.fullRing).toBeNull();
    expect(clippedLimb?.stitchedLoops).toHaveLength(1);
    const loop = clippedLimb!.stitchedLoops[0];
    expect(loop).toHaveLength(2);
    expect(loop[0].type).toBe('poly');
    expect(loop[1].type).toBe('arc');
    if (loop[1].type === 'arc') {
      // Exit is at bottom-right (+angle), entry is at top-right (-angle), so arc sweeps CCW from >0 to <0
      expect(loop[1].from).toBeGreaterThan(0);
      expect(loop[1].to).toBeLessThan(0);
    }
  });
});
