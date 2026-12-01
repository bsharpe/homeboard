import { describe, expect, it } from 'vitest';
import { buildSparklinePaths } from './StocksSlide';

describe('buildSparklinePaths', () => {
  it('returns null when fewer than 2 valid data points exist', () => {
    expect(buildSparklinePaths([])).toBeNull();
    expect(buildSparklinePaths([100])).toBeNull();
    expect(buildSparklinePaths([Number.NaN, 100, Number.POSITIVE_INFINITY])).toBeNull();
  });

  it('generates line and closed area SVG paths spanning the chart bounds', () => {
    const result = buildSparklinePaths([100, 150, 125], 220, 96);
    expect(result).not.toBeNull();
    expect(result!.linePath).toBe('M 2 84 L 110 5 L 218 44.5');
    expect(result!.areaPath).toBe('M 2 84 L 110 5 L 218 44.5 L 218 96 L 2 96 Z');
  });

  it('centers flat series vertically without dividing by zero', () => {
    const result = buildSparklinePaths([50, 50, 50], 220, 96);
    expect(result).not.toBeNull();
    expect(result!.linePath).toBe('M 2 44.5 L 110 44.5 L 218 44.5');
  });
});
