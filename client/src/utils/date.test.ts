import { describe, expect, it } from 'vitest';
import { buildCalendarGrid, formatShortDate, getMultiDaySpanInfo, mapEventsByDay } from './date';
import type { CalendarEvent } from '../../../shared/types';

describe('formatShortDate', () => {
  it('formats numeric month and day in the configured timezone', () => {
    expect(formatShortDate(new Date('2026-12-24T22:15:00Z'), 'America/Denver')).toBe('12/24');
    expect(formatShortDate(new Date('2026-04-05T15:00:00Z'), 'America/Denver')).toBe('4/5');
    // 03:00 UTC on Dec 25 is still 8:00 PM Dec 24 in America/Denver
    expect(formatShortDate(new Date('2026-12-25T03:00:00Z'), 'America/Denver')).toBe('12/24');
    expect(formatShortDate(new Date('2026-12-25T03:00:00Z'), 'UTC')).toBe('12/25');
  });
});

describe('date grid & multi-day mapping', () => {
  it('expands multi-day all-day events across each covered day', () => {
    const events: CalendarEvent[] = [
      {
        id: 'holiday-1',
        title: 'Thanksgiving Break',
        start: '2026-11-26',
        end: '2026-11-29',
        allDay: true,
        calendarId: 'fam',
        calendarName: 'Family',
        color: '#f59e0b',
      },
    ];

    const byDay = mapEventsByDay(events, 'America/Denver');
    expect(byDay.get('2026-11-26')).toHaveLength(1);
    expect(byDay.get('2026-11-27')).toHaveLength(1);
    expect(byDay.get('2026-11-28')).toHaveLength(1);
    expect(byDay.get('2026-11-29')).toBeUndefined();
  });

  it('builds a 28-day rolling-4w grid and highlights today', () => {
    const now = new Date('2026-11-20T15:00:00Z'); // 8:00 AM MST in Santa Fe
    const byDay = new Map<string, CalendarEvent[]>();
    const grid = buildCalendarGrid(now, 'America/Denver', 'rolling-4w', 0, byDay);

    expect(grid.days).toHaveLength(28);
    expect(grid.weekCount).toBe(4);
    const todayCells = grid.days.filter((d) => d.isToday);
    expect(todayCells).toHaveLength(1);
    expect(todayCells[0].dateKey).toBe('2026-11-20');

    const nextMonthDays = grid.days.filter((d) => d.isNextMonth);
    expect(nextMonthDays[0].dateKey).toBe('2026-12-01');
    expect(nextMonthDays).toHaveLength(12);
    expect(grid.days.find((d) => d.dateKey === '2026-11-30')?.isNextMonth).toBe(false);
  });

  it('marks next-month days accurately across year boundaries and ignores prior month', () => {
    const byDay = new Map<string, CalendarEvent[]>();

    // Early in month: leading days from previous month should not be marked isNextMonth
    const earlyDec = new Date('2026-12-02T15:00:00Z');
    const earlyGrid = buildCalendarGrid(earlyDec, 'America/Denver', 'rolling-4w', 0, byDay);
    expect(earlyGrid.days.find((d) => d.dateKey === '2026-11-29')?.isNextMonth).toBe(false);
    expect(earlyGrid.days.find((d) => d.dateKey === '2026-11-30')?.isNextMonth).toBe(false);
    expect(earlyGrid.days.every((d) => !d.isNextMonth)).toBe(true);

    // Late December: January days in the following year should be marked isNextMonth
    const lateDec = new Date('2026-12-28T15:00:00Z');
    const lateGrid = buildCalendarGrid(lateDec, 'America/Denver', 'rolling-4w', 0, byDay);
    expect(lateGrid.days.find((d) => d.dateKey === '2026-12-31')?.isNextMonth).toBe(false);
    expect(lateGrid.days.find((d) => d.dateKey === '2027-01-01')?.isNextMonth).toBe(true);
    expect(lateGrid.days.find((d) => d.dateKey === '2027-01-23')?.isNextMonth).toBe(true);
  });

  it('computes connected multi-day ribbon edges across week boundaries', () => {
    const trip: CalendarEvent = {
      id: 'trip-1',
      title: 'Ski Trip',
      start: '2026-11-26',
      end: '2026-11-30', // Thu 26, Fri 27, Sat 28, Sun 29
      allDay: true,
      calendarId: 'fam',
      calendarName: 'Family',
      color: '#34d399',
    };

    // Thu (col 4): start of span, connects right
    expect(getMultiDaySpanInfo(trip, '2026-11-26', 4)).toEqual({
      isMultiDay: true,
      continuesLeft: false,
      continuesRight: true,
      connectsLeftInRow: false,
      connectsRightInRow: true,
      showLabel: true,
    });

    // Fri (col 5): middle of span, connects both sides, hides duplicate label
    expect(getMultiDaySpanInfo(trip, '2026-11-27', 5)).toEqual({
      isMultiDay: true,
      continuesLeft: true,
      continuesRight: true,
      connectsLeftInRow: true,
      connectsRightInRow: true,
      showLabel: false,
    });

    // Sat (col 6): end of row, connects left only
    expect(getMultiDaySpanInfo(trip, '2026-11-28', 6)).toEqual({
      isMultiDay: true,
      continuesLeft: true,
      continuesRight: true,
      connectsLeftInRow: true,
      connectsRightInRow: false,
      showLabel: false,
    });

    // Sun (col 0): start of new week row, shows label again, end of event
    expect(getMultiDaySpanInfo(trip, '2026-11-29', 0)).toEqual({
      isMultiDay: true,
      continuesLeft: true,
      continuesRight: false,
      connectsLeftInRow: false,
      connectsRightInRow: false,
      showLabel: true,
    });
  });

  it('shows the title on the first visible cell when earlier days fall off the calendar or overflow', () => {
    const trip: CalendarEvent = {
      id: 'trip-2',
      title: 'Spring Break',
      start: '2026-11-12',
      end: '2026-11-18', // Started before Sunday Nov 15 grid start
      allDay: true,
      calendarId: 'fam',
      calendarName: 'Family',
      color: '#38bdf8',
    };

    // First cell of grid (col 0): event started earlier, still shows label
    expect(getMultiDaySpanInfo(trip, '2026-11-15', 0, false, true)).toEqual({
      isMultiDay: true,
      continuesLeft: true,
      continuesRight: true,
      connectsLeftInRow: false,
      connectsRightInRow: true,
      showLabel: true,
    });

    // Mid-week cell (col 2) where prior day was hidden by overflow: shows label and does not connect left
    expect(getMultiDaySpanInfo(trip, '2026-11-16', 2, false, true)).toEqual({
      isMultiDay: true,
      continuesLeft: true,
      continuesRight: true,
      connectsLeftInRow: false,
      connectsRightInRow: true,
      showLabel: true,
    });

    // Next day (col 3) after visible label cell: hides label and connects left
    expect(getMultiDaySpanInfo(trip, '2026-11-17', 3, true, false)).toEqual({
      isMultiDay: true,
      continuesLeft: true,
      continuesRight: false,
      connectsLeftInRow: true,
      connectsRightInRow: false,
      showLabel: false,
    });
  });
});
