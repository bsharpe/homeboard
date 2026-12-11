import { describe, expect, it } from 'vitest';
import type { WeatherAlert } from '../../../shared/types';
import { getWeatherAlertGist, getWeatherAlertTooltip } from './weatherAlert';

describe('weatherAlert helpers', () => {
  it('prefers summary over boilerplate headline', () => {
    const alert: WeatherAlert = {
      id: 'sps-1',
      event: 'Special Weather Statement',
      headline: 'Special Weather Statement issued December 11 at 6:48AM MST by NWS Albuquerque NM',
      summary: 'Wintry travel due to cold temperatures and slick roads Saturday night and Sunday',
      description: 'Winter travel conditions look increasingly likely Saturday night and Sunday.',
      severity: 'Moderate',
    };

    expect(getWeatherAlertGist(alert)).toBe(
      'Wintry travel due to cold temperatures and slick roads Saturday night and Sunday'
    );
    expect(getWeatherAlertTooltip(alert)).toContain(alert.headline);
    expect(getWeatherAlertTooltip(alert)).toContain(alert.description!);
  });

  it('extracts gist from description if summary is missing', () => {
    const alert: WeatherAlert = {
      id: 'sps-2',
      event: 'Special Weather Statement',
      headline: 'Special Weather Statement issued December 11 at 6:48AM MST by NWS Albuquerque NM',
      description:
        'Winter travel conditions look increasingly likely Saturday night\nand Sunday across central New Mexico. Roads may become slick.',
      severity: 'Moderate',
    };

    expect(getWeatherAlertGist(alert)).toBe(
      'Winter travel conditions look increasingly likely Saturday night and Sunday across central New Mexico.'
    );
  });

  it('falls back to headline when neither summary nor description exists', () => {
    const alert: WeatherAlert = {
      id: 'wsw-1',
      event: 'Winter Storm Warning',
      headline: 'Heavy snow expected tonight',
      severity: 'Severe',
    };

    expect(getWeatherAlertGist(alert)).toBe('Heavy snow expected tonight');
  });

  it('returns null when headline only repeats the event name', () => {
    const alert: WeatherAlert = {
      id: 'sps-3',
      event: 'Special Weather Statement',
      headline: 'Special Weather Statement',
      severity: 'Moderate',
    };

    expect(getWeatherAlertGist(alert)).toBeNull();
  });
});
