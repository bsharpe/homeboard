import { describe, expect, it } from 'vitest';
import {
  computeUsSolarTerminator,
  getSolarAltitudeDeg,
  getSubsolarPoint,
  isUsZoneDaylight,
} from './sunTerminator';

describe('sunTerminator', () => {
  it('computes accurate subsolar declination and longitude across seasons', () => {
    // June solstice near 18:00 UTC -> sun near Tropic of Cancer (+23.4°) and ~90°W
    const june = getSubsolarPoint(new Date('2026-06-21T18:00:00Z'));
    expect(june.latitude).toBeGreaterThan(23.0);
    expect(june.latitude).toBeLessThan(23.6);
    expect(june.longitude).toBeCloseTo(-90, 0);

    // December solstice near 12:00 UTC -> sun near Tropic of Capricorn (-23.4°) and ~0°
    const dec = getSubsolarPoint(new Date('2026-12-21T12:00:00Z'));
    expect(dec.latitude).toBeLessThan(-23.0);
    expect(dec.latitude).toBeGreaterThan(-23.6);
    expect(Math.abs(dec.longitude)).toBeLessThan(2);

    // March equinox near 12:00 UTC -> declination close to 0°
    const mar = getSubsolarPoint(new Date('2026-03-20T12:00:00Z'));
    expect(Math.abs(mar.latitude)).toBeLessThan(1.0);
  });

  it('detects sunrise sweeping west across the lower 48 with night on the west side', () => {
    // Dec 1, 13:30 UTC = 8:30 AM EST / 7:30 AM CST / 6:30 AM MST / 5:30 AM PST
    const morning = new Date('2026-12-01T13:30:00Z');
    const term = computeUsSolarTerminator(morning);

    expect(term.phase).toBe('sunrise');
    expect(term.isLineOverUs).toBe(true);
    expect(term.sunLinePath).toMatch(/^M/);
    expect(term.nightPath).toContain('-700,920');
    expect(term.twilightBandPath).toMatch(/^M.*Z$/);
    expect(term.sunMarkerPoint).not.toBeNull();

    // East coast is already sunlit, West coast is still dark
    expect(isUsZoneDaylight(morning, 'eastern')).toBe(true);
    expect(isUsZoneDaylight(morning, 'pacific')).toBe(false);
  });

  it('detects sunset sweeping west across the lower 48 with night on the east side', () => {
    // Dec 1, 23:30 UTC = 6:30 PM EST / 5:30 PM CST / 4:30 PM MST / 3:30 PM PST
    const evening = new Date('2026-12-01T23:30:00Z');
    const term = computeUsSolarTerminator(evening);

    expect(term.phase).toBe('sunset');
    expect(term.isLineOverUs).toBe(true);
    expect(term.sunLinePath).toMatch(/^M/);
    expect(term.nightPath).toContain('1700,920');
    expect(term.twilightBandPath).toMatch(/^M.*Z$/);

    // West coast is still sunlit, East coast is already dark
    expect(isUsZoneDaylight(evening, 'pacific')).toBe(true);
    expect(isUsZoneDaylight(evening, 'eastern')).toBe(false);
  });

  it('handles full daylight across all 4 US time zones with a sunset countdown', () => {
    // June 21, 18:00 UTC = 2 PM EDT / 1 PM CDT / 12 PM MDT / 11 AM PDT
    const midday = new Date('2026-06-21T18:00:00Z');
    const term = computeUsSolarTerminator(midday);

    expect(term.phase).toBe('all-day');
    expect(term.isLineOverUs).toBe(false);
    expect(term.sunLinePath).toBeNull();
    expect(term.nightPath).toBeNull();
    expect(term.nextCrossingType).toBe('sunset');
    expect(term.nextCrossingMinutes).toBeGreaterThan(200);
    expect(term.nextCrossingMinutes).toBeLessThan(600);

    expect(isUsZoneDaylight(midday, 'pacific')).toBe(true);
    expect(isUsZoneDaylight(midday, 'mountain')).toBe(true);
    expect(isUsZoneDaylight(midday, 'central')).toBe(true);
    expect(isUsZoneDaylight(midday, 'eastern')).toBe(true);
  });

  it('handles full night across all 4 US time zones with a sunrise countdown', () => {
    // Dec 1, 06:00 UTC = 1 AM EST / 12 AM CST / 11 PM MST / 10 PM PST
    const midnight = new Date('2026-12-01T06:00:00Z');
    const term = computeUsSolarTerminator(midnight);

    expect(term.phase).toBe('all-night');
    expect(term.isLineOverUs).toBe(false);
    expect(term.sunLinePath).toBeNull();
    expect(term.nightPath).not.toBeNull();
    expect(term.nextCrossingType).toBe('sunrise');
    expect(term.nextCrossingMinutes).toBeGreaterThan(200);
    expect(term.nextCrossingMinutes).toBeLessThan(500);

    expect(getSolarAltitudeDeg(midnight, -96, 39)).toBeLessThan(-20);
    expect(isUsZoneDaylight(midnight, 'pacific')).toBe(false);
    expect(isUsZoneDaylight(midnight, 'eastern')).toBe(false);
  });
});
