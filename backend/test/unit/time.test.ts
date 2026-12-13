import { describe, expect, it } from 'vitest';
import { addDays, isoInZone, localParts, resolveEventTimes, resolveLocal, startOfWeek, TimeRangeError } from '../../src/lib/time.js';

describe('venue-local times', () => {
  it('turns a local date and times into real instants', () => {
    const t = resolveEventTimes('2026-07-10', '09:00', '17:30', 'Europe/Berlin');
    expect(t.startAt.toISOString()).toBe('2026-07-10T07:00:00.000Z'); // CEST is UTC+2
    expect(t.endAt.toISOString()).toBe('2026-07-10T15:30:00.000Z');
    expect(t.durationMinutes).toBe(510);
    expect(t.endsNextDay).toBe(false);
  });

  it('runs past midnight when the end is before the start', () => {
    const t = resolveEventTimes('2026-12-31', '19:00', '01:00', 'Europe/London');
    expect(t.endsNextDay).toBe(true);
    expect(t.endDate).toBe('2027-01-01');
    expect(t.durationMinutes).toBe(6 * 60);
    expect(isoInZone(t.endAt, 'Europe/London')).toBe('2027-01-01T01:00:00+00:00');
  });

  it('treats an end of 00:00 as midnight that night', () => {
    const t = resolveEventTimes('2026-05-01', '18:00', '00:00', 'America/New_York');
    expect(t.endDate).toBe('2026-05-02');
    expect(t.durationMinutes).toBe(360);
  });

  it('refuses an event that starts and ends at the same time', () => {
    expect(() => resolveEventTimes('2026-05-01', '18:00', '18:00', 'UTC')).toThrow(TimeRangeError);
  });

  it('counts the real duration across the spring clock change', () => {
    // Berlin: 02:00 becomes 03:00 on 28 March 2027. 22:00 to 04:00 is five real hours.
    const t = resolveEventTimes('2027-03-27', '22:00', '04:00', 'Europe/Berlin');
    expect(t.durationMinutes).toBe(5 * 60);
    expect(isoInZone(t.startAt, 'Europe/Berlin')).toBe('2027-03-27T22:00:00+01:00');
    expect(isoInZone(t.endAt, 'Europe/Berlin')).toBe('2027-03-28T04:00:00+02:00');
  });

  it('counts the real duration across the autumn clock change', () => {
    // London: 02:00 becomes 01:00 on 31 October 2027. 22:00 to 04:00 is seven real hours.
    const t = resolveEventTimes('2027-10-30', '22:00', '04:00', 'Europe/London');
    expect(t.durationMinutes).toBe(7 * 60);
  });

  it('refuses a time that the clocks skip', () => {
    expect(() => resolveEventTimes('2027-03-14', '02:30', '05:00', 'America/New_York')).toThrow(/clocks go forward/);
    expect(resolveLocal('2027-03-14', '02:30', 'America/New_York').kind).toBe('gap');
  });

  it('uses the first occurrence of a time that happens twice', () => {
    const r = resolveLocal('2027-11-07', '01:30', 'America/New_York');
    expect(r.kind).toBe('ambiguous');
    const t = resolveEventTimes('2027-11-07', '01:30', '03:00', 'America/New_York');
    expect(t.notes.length).toBe(1);
    expect(t.durationMinutes).toBe(150); // 01:30 EDT to 03:00 EST
  });

  it('handles the southern hemisphere', () => {
    // Sydney clocks go back at 03:00 on 4 April 2027.
    const t = resolveEventTimes('2027-04-03', '22:00', '04:00', 'Australia/Sydney');
    expect(t.durationMinutes).toBe(7 * 60);
    expect(localParts(t.startAt, 'Australia/Sydney')).toEqual({ date: '2027-04-03', time: '22:00' });
  });

  it('does calendar arithmetic', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(startOfWeek('2026-12-13')).toBe('2026-12-07'); // a Sunday → the Monday before
    expect(startOfWeek('2026-12-07')).toBe('2026-12-07');
  });
});
