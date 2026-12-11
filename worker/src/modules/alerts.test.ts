import { describe, expect, it, vi } from 'vitest';
import { CacheStore } from '../cache.js';
import { extractAlertSummary, humanizeAllCaps, resolveAlerts } from './alerts.js';

describe('humanizeAllCaps', () => {
  it('converts ALL-CAPS NWS headlines to natural sentence case while preserving days, times, and highways', () => {
    expect(
      humanizeAllCaps(
        'WINTRY TRAVEL DUE TO COLD TEMPERATURES AND SLICK ROADS SATURDAY NIGHT AND SUNDAY'
      )
    ).toBe('Wintry travel due to cold temperatures and slick roads Saturday night and Sunday');

    expect(
      humanizeAllCaps('GUSTY WINDS THROUGH 730 PM MST ALONG I-25 AND US-285')
    ).toBe('Gusty winds through 7:30 PM MST along I-25 and US-285');
  });

  it('leaves mixed-case NWS headlines untouched', () => {
    expect(humanizeAllCaps('Light Accumulating Mountain Snow Today')).toBe(
      'Light Accumulating Mountain Snow Today'
    );
    expect(humanizeAllCaps('Light snow accumulations in higher elevations this morning')).toBe(
      'Light snow accumulations in higher elevations this morning'
    );
  });
});

describe('extractAlertSummary', () => {
  it('uses substantive parameters.NWSheadline for Special Weather Statements (Santa Fe, NM example)', () => {
    const summary = extractAlertSummary({
      event: 'Special Weather Statement',
      headline: 'Special Weather Statement issued December 11 at 6:48AM MST by NWS Albuquerque NM',
      description:
        'Winter travel conditions look increasingly likely Saturday night\nand Sunday across parts of central and eastern New Mexico. A cold\nfront that crosses Saturday will cause temperatures to fall.',
      parameters: {
        NWSheadline: [
          'WINTRY TRAVEL DUE TO COLD TEMPERATURES AND SLICK ROADS SATURDAY NIGHT AND SUNDAY',
        ],
      },
    });

    expect(summary).toBe(
      'Wintry travel due to cold temperatures and slick roads Saturday night and Sunday'
    );
  });

  it('falls back to description prose when Special Weather Statement has no NWSheadline', () => {
    const summary = extractAlertSummary({
      event: 'Special Weather Statement',
      headline: 'Special Weather Statement issued December 11 at 6:48AM MST by NWS Albuquerque NM',
      description:
        'Winter travel conditions look increasingly likely Saturday night\nand Sunday across parts of central and eastern New Mexico. A cold\nfront that crosses Saturday will cause temperatures to fall.',
    });

    expect(summary).toBe(
      'Winter travel conditions look increasingly likely Saturday night and Sunday across parts of central and eastern New Mexico.'
    );
  });

  it('skips county-enumeration NWSheadline and strips radar timestamp prefix from description', () => {
    const summary = extractAlertSummary({
      event: 'Special Weather Statement',
      headline: 'Special Weather Statement issued December 11 at 5:37AM MST by NWS Billings MT',
      description:
        'At 537 AM MST, Snow showers will impact the morning commute.\n\nLocations impacted include...\nLivingston, Red Lodge, Big Timber.',
      parameters: {
        NWSheadline: [
          'SNOW SHOWERS WILL IMPACT SOUTHWESTERN WHEATLAND...SWEET GRASS... SOUTHWESTERN STILLWATER...CENTRAL PARK COUNTIES UNTIL 730 AM MST',
        ],
      },
    });

    expect(summary).toBe('Snow showers will impact the morning commute.');
  });

  it('extracts structured * WHAT... and * WHEN... bullets for advisories and warnings', () => {
    const summary = extractAlertSummary({
      event: 'Winter Weather Advisory',
      headline:
        'Winter Weather Advisory issued December 11 at 6:14AM PST until December 11 at 10:00PM PST by NWS Pendleton OR',
      description:
        '* WHAT...Snow. Additional snow accumulations of 3 to 6 inches. Winds\ngusting as high as 35 mph.\n\n* WHERE...Upper Slopes of the Eastern Washington Cascades Crest.\n\n* WHEN...Until 10 PM PST this evening.\n\n* IMPACTS...Travel could be difficult.',
      parameters: {
        NWSheadline: ['WINTER WEATHER ADVISORY REMAINS IN EFFECT UNTIL 10 PM PST THIS EVENING'],
      },
    });

    expect(summary).toBe(
      'Snow. Additional snow accumulations of 3 to 6 inches. Winds gusting as high as 35 mph (Until 10 PM PST this evening)'
    );
  });

  it('extracts the event-specific clause from multi-hazard * WHAT... descriptions', () => {
    const summary = extractAlertSummary({
      event: 'Dense Fog Advisory',
      headline:
        'Dense Fog Advisory issued December 11 at 4:11AM AKST until December 11 at 9:00AM AKST by NWS Juneau AK',
      description:
        '* WHAT...For the Dense Fog Advisory, visibility 1/4 mile or less in\ndense fog. For the Wind Advisory, southeast winds 20 to 30 mph with\ngusts up to 45 mph expected.\n\n* WHEN...For the Dense Fog Advisory, until 9 AM AKST this morning. For\nthe Wind Advisory, from 3 AM to 3 PM AKST Saturday.',
      parameters: {
        NWSheadline: [
          'WIND ADVISORY IN EFFECT FROM 3 AM TO 3 PM AKST SATURDAY... ...DENSE FOG ADVISORY REMAINS IN EFFECT UNTIL 9 AM AKST THIS MORNING',
        ],
      },
    });

    expect(summary).toBe('Visibility 1/4 mile or less in dense fog (Until 9 AM AKST this morning)');
  });

  it('handles ...HEADER... narrative advisories cleanly', () => {
    const summary = extractAlertSummary({
      event: 'Winter Weather Advisory',
      headline:
        'Winter Weather Advisory issued December 11 at 4:52AM AKST until December 12 at 3:00PM AKST by NWS Juneau AK',
      description:
        '...ACCUMULATING SNOW FOR HAINES AND KLONDIKE HIGHWAYS...\n\n.A strong front approaching the panhandle is expected to bring snow\nto the upper elevations of the northern highways.',
      parameters: {
        NWSheadline: ['WINTER WEATHER ADVISORY IN EFFECT FROM 3 AM TO 3 PM AKST SATURDAY'],
      },
    });

    expect(summary).toBe(
      'A strong front approaching the panhandle is expected to bring snow to the upper elevations of the northern highways.'
    );
  });

  it('uses non-boilerplate headline fallback and omits boilerplate-only headline', () => {
    expect(
      extractAlertSummary({
        event: 'Winter Storm Warning',
        headline: 'Heavy snow expected tonight',
      })
    ).toBe('Heavy snow expected tonight');

    expect(
      extractAlertSummary({
        event: 'Special Weather Statement',
        headline: 'Special Weather Statement issued December 11 at 6:48AM MST by NWS Albuquerque NM',
      })
    ).toBeUndefined();
  });
});

describe('resolveAlerts', () => {
  it('populates summary and description on returned WeatherAlert records', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          features: [
            {
              id: 'sps-santafe',
              properties: {
                id: 'sps-santafe',
                event: 'Special Weather Statement',
                headline:
                  'Special Weather Statement issued December 11 at 6:48AM MST by NWS Albuquerque NM',
                severity: 'Moderate',
                urgency: 'Expected',
                description:
                  'Winter travel conditions look increasingly likely Saturday night and Sunday.',
                parameters: {
                  NWSheadline: [
                    'WINTRY TRAVEL DUE TO COLD TEMPERATURES AND SLICK ROADS SATURDAY NIGHT AND SUNDAY',
                  ],
                },
              },
            },
          ],
        }),
        { status: 200 }
      );
    });

    const alerts = await resolveAlerts(35.687, -105.9378, new CacheStore(), {
      fetchFn: fetchMock,
    });

    expect(alerts).toHaveLength(1);
    expect(alerts[0].event).toBe('Special Weather Statement');
    expect(alerts[0].summary).toBe(
      'Wintry travel due to cold temperatures and slick roads Saturday night and Sunday'
    );
    expect(alerts[0].description).toContain('Winter travel conditions');
  });
});
