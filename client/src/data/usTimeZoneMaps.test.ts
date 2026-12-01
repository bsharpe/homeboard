import { describe, expect, it } from 'vitest';
import {
  US_INTERNAL_BORDERS_PATH,
  US_LOWER_48_VIEWBOX,
  US_OUTLINE_PATH,
  US_TIME_ZONES,
  US_TZ_DIVIDER_PATHS,
  projectUsAlbers,
  projectUsAlbersUnclamped,
  resolveUsTimeZoneId,
} from './usTimeZoneMaps';

describe('usTimeZoneMaps', () => {
  it('defines all 4 contiguous US time zones ordered West to East', () => {
    expect(US_TIME_ZONES.map((z) => z.id)).toEqual([
      'pacific',
      'mountain',
      'central',
      'eastern',
    ]);
    expect(US_TIME_ZONES.map((z) => z.timezone)).toEqual([
      'America/Los_Angeles',
      'America/Denver',
      'America/Chicago',
      'America/New_York',
    ]);
  });

  it('provides non-empty SVG geometry and valid viewBox/clock specs for every zone', () => {
    expect(US_OUTLINE_PATH.startsWith('M')).toBe(true);
    expect(US_INTERNAL_BORDERS_PATH.startsWith('M')).toBe(true);

    for (const zone of US_TIME_ZONES) {
      expect(zone.zonePath.startsWith('M')).toBe(true);
      expect(zone.dividerPath.startsWith('M')).toBe(true);
      const [vx, vy, vw, vh] = zone.viewBox;
      const [cx, cy] = zone.clockCenter;
      expect(vw).toBeGreaterThan(0);
      expect(vh).toBeGreaterThan(0);
      expect(zone.clockRadius).toBeGreaterThan(0);
      // Clock face must sit comfortably inside its map viewBox
      expect(cx - zone.clockRadius).toBeGreaterThan(vx);
      expect(cx + zone.clockRadius).toBeLessThan(vx + vw);
      expect(cy - zone.clockRadius).toBeGreaterThan(vy);
      expect(cy + zone.clockRadius).toBeLessThan(vy + vh);
    }
  });

  it('projects contiguous US coordinates into the Albers USA 975x610 space', () => {
    // Four Corners (-109.045, 36.999) aligns with us-atlas states-albers-10m (264.64, 327.96)
    const fourCorners = projectUsAlbers(-109.045, 36.999);
    expect(fourCorners).not.toBeNull();
    expect(fourCorners![0]).toBeCloseTo(264.64, 1);
    expect(fourCorners![1]).toBeCloseTo(327.96, 1);

    // Santa Fe, NM sits inside the Mountain viewBox
    const santaFe = projectUsAlbers(-105.9378, 35.687);
    expect(santaFe).not.toBeNull();
    const mountain = US_TIME_ZONES.find((z) => z.id === 'mountain')!;
    const [vx, vy, vw, vh] = mountain.viewBox;
    expect(santaFe![0]).toBeGreaterThan(vx);
    expect(santaFe![0]).toBeLessThan(vx + vw);
    expect(santaFe![1]).toBeGreaterThan(vy);
    expect(santaFe![1]).toBeLessThan(vy + vh);

    // Out-of-bounds coordinates (e.g. Honolulu, London) return null
    expect(projectUsAlbers(-157.8583, 21.3069)).toBeNull();
    expect(projectUsAlbers(-0.1276, 51.5072)).toBeNull();

    // Unclamped projection still handles slightly extended coordinates for clipped overlays
    const northCanada = projectUsAlbersUnclamped(-96, 55);
    expect(northCanada).not.toBeNull();
    expect(northCanada![1]).toBeLessThan(0);
  });

  it('exports combined lower-48 viewBox and 3 deduplicated interior time zone dividers', () => {
    expect(US_LOWER_48_VIEWBOX).toMatch(/^\d+ \d+ \d+ \d+$/);
    expect(US_TZ_DIVIDER_PATHS).toHaveLength(3);
    for (const d of US_TZ_DIVIDER_PATHS) {
      expect(d.startsWith('M')).toBe(true);
    }
  });

  it('resolves common US IANA timezones to their contiguous US zone ID', () => {
    expect(resolveUsTimeZoneId('America/Los_Angeles')).toBe('pacific');
    expect(resolveUsTimeZoneId('America/Denver')).toBe('mountain');
    expect(resolveUsTimeZoneId('America/Phoenix')).toBe('mountain');
    expect(resolveUsTimeZoneId('America/Chicago')).toBe('central');
    expect(resolveUsTimeZoneId('America/New_York')).toBe('eastern');
    expect(resolveUsTimeZoneId('America/Detroit')).toBe('eastern');
    expect(resolveUsTimeZoneId('Europe/London')).toBeNull();
  });
});
