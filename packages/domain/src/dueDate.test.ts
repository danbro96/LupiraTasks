import { describe, it, expect } from 'vitest';
import {
  NO_DUE,
  dueAtTime,
  dueDayOf,
  dueFromInputs,
  dueFromText,
  dueInDays,
  dueInstantOf,
  dueNextWeekend,
  dueOnDay,
  formatDue,
  sameDue,
  toDateInputValue,
  toTimeInputValue,
  withDay,
} from './dueDate';

const zone = 'Europe/Stockholm';
const at = (iso: string) => Temporal.Instant.from(iso);
// Noon on Wed 2026-06-10 local, away from midnight so day-boundary math is stable.
const clock = { now: at('2026-06-10T12:00:00+02:00'), zone };
const day = (iso: string) => Temporal.PlainDate.from(iso);
const timed = (iso: string, h: number, m: number) => dueAtTime(day(iso), h, m, zone);

describe('dueDate', () => {
  it('quick picks and the date picker give a whole-day due', () => {
    expect(dueInDays(0, clock)).toEqual({ dueOn: '2026-06-10', dueAt: null });
    expect(dueInDays(1, clock)).toEqual({ dueOn: '2026-06-11', dueAt: null });
    expect(dueInDays(-1, clock)).toEqual({ dueOn: '2026-06-09', dueAt: null });
    expect(dueOnDay(day('2026-06-20'))).toEqual({ dueOn: '2026-06-20', dueAt: null });
  });

  it('reads today in the clock zone, not UTC', () => {
    const lateEvening = { now: at('2026-06-10T23:30:00+02:00'), zone };
    expect(dueInDays(0, lateEvening).dueOn).toBe('2026-06-10');
  });

  it('dueNextWeekend lands on the coming Saturday', () => {
    expect(dueNextWeekend(clock)).toEqual({ dueOn: '2026-06-13', dueAt: null });
    expect(dueNextWeekend({ now: at('2026-06-13T12:00:00+02:00'), zone })).toEqual({ dueOn: '2026-06-20', dueAt: null });
  });

  it('dueAtTime gives a timed due at that local time on that day', () => {
    expect(timed('2026-06-20', 14, 30)).toEqual({ dueOn: null, dueAt: '2026-06-20T12:30:00.000Z' });
  });

  it('dueAtTime keeps the wall time across a DST change', () => {
    expect(timed('2026-03-29', 12, 0).dueAt).toBe('2026-03-29T10:00:00.000Z');
    expect(timed('2026-03-28', 12, 0).dueAt).toBe('2026-03-28T11:00:00.000Z');
  });

  it('labels today / tomorrow / yesterday relative to now', () => {
    expect(formatDue(dueInDays(0, clock), clock)?.label).toBe('Today');
    expect(formatDue(dueInDays(1, clock), clock)?.label).toBe('Tomorrow');
    expect(formatDue(dueInDays(-1, clock), clock)?.label).toBe('Yesterday');
  });

  it('uses a short month/day label for further-out dates', () => {
    const r = formatDue(dueInDays(40, clock), clock);
    expect(r).not.toBeNull();
    expect(['Today', 'Tomorrow', 'Yesterday']).not.toContain(r!.label);
  });

  it('shows the time beside the day for a timed due', () => {
    const time = new Date('2026-06-11T09:05:00+02:00').toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', timeZone: zone });
    expect(formatDue(timed('2026-06-11', 9, 5), clock)?.label).toBe(`Tomorrow ${time}`);
  });

  it('a whole-day due is overdue only once its day has passed', () => {
    expect(formatDue(dueInDays(0, clock), clock)?.overdue).toBe(false);
    expect(formatDue(dueInDays(-1, clock), clock)?.overdue).toBe(true);
    expect(formatDue(dueInDays(5, clock), clock)?.overdue).toBe(false);
    const due = { dueOn: '2026-06-10' };
    expect(formatDue(due, { now: at('2026-06-10T23:59:59+02:00'), zone })?.overdue).toBe(false);
    expect(formatDue(due, { now: at('2026-06-11T00:00:00+02:00'), zone })?.overdue).toBe(true);
  });

  it('a timed due is overdue once its instant has passed', () => {
    expect(formatDue(timed('2026-06-10', 11, 59), clock)?.overdue).toBe(true);
    expect(formatDue(timed('2026-06-10', 12, 1), clock)?.overdue).toBe(false);
  });

  it('returns null when there is no readable due', () => {
    expect(formatDue(null)).toBeNull();
    expect(formatDue(undefined)).toBeNull();
    expect(formatDue(NO_DUE)).toBeNull();
    expect(formatDue({ dueAt: 'not-a-date' })).toBeNull();
    expect(formatDue({ dueOn: '2026-02-30' })).toBeNull();
  });

  it('dueDayOf is the day of a whole-day due and the local day of a timed one', () => {
    expect(dueDayOf({ dueOn: '2026-06-18' })?.toString()).toBe('2026-06-18');
    expect(dueDayOf(timed('2026-06-18', 8, 15), zone)?.toString()).toBe('2026-06-18');
    expect(dueDayOf({ dueAt: '2026-06-18T23:30:00.000Z' }, zone)?.toString()).toBe('2026-06-19');
    expect(dueDayOf(NO_DUE)).toBeNull();
  });

  it('dueInstantOf is the start of a whole-day due and the instant of a timed one', () => {
    expect(dueInstantOf({ dueOn: '2026-06-18' }, zone)?.toString()).toBe('2026-06-17T22:00:00Z');
    expect(dueInstantOf(timed('2026-06-18', 8, 15), zone)?.toString()).toBe('2026-06-18T06:15:00Z');
    expect(dueInstantOf(NO_DUE)).toBeNull();
  });

  it('withDay moves a due to another day, keeping a timed due\'s time', () => {
    expect(withDay({ dueOn: '2026-06-18' }, day('2026-06-20'), zone)).toEqual({ dueOn: '2026-06-20', dueAt: null });
    expect(withDay(null, day('2026-06-20'), zone)).toEqual({ dueOn: '2026-06-20', dueAt: null });
    expect(withDay(timed('2026-06-18', 8, 15), day('2026-06-20'), zone)).toEqual(timed('2026-06-20', 8, 15));
  });

  it('round-trips through the date and time inputs', () => {
    expect(toDateInputValue({ dueOn: '2026-06-18' }, zone)).toBe('2026-06-18');
    expect(toTimeInputValue({ dueOn: '2026-06-18' }, zone)).toBe('');
    const due = timed('2026-06-18', 7, 5);
    expect(toDateInputValue(due, zone)).toBe('2026-06-18');
    expect(toTimeInputValue(due, zone)).toBe('07:05');
    expect(dueFromInputs('2026-06-18', '07:05', zone)).toEqual(due);
    expect(dueFromInputs('2026-06-18', '', zone)).toEqual({ dueOn: '2026-06-18', dueAt: null });
    expect(dueFromInputs('', '07:05', zone)).toEqual(NO_DUE);
    expect(dueFromInputs('0202-06-18', '', zone)).toBeNull();
  });

  it('sameDue matches the same day or the same instant', () => {
    expect(sameDue({ dueOn: '2026-06-18', dueAt: null }, { dueOn: '2026-06-18' })).toBe(true);
    expect(sameDue({ dueOn: '2026-06-18' }, { dueOn: '2026-06-19' })).toBe(false);
    expect(sameDue(timed('2026-06-18', 14, 30), { dueAt: '2026-06-18T14:30:00+02:00' })).toBe(true);
    expect(sameDue(timed('2026-06-18', 14, 30), timed('2026-06-18', 14, 31))).toBe(false);
  });

  it('sameDue treats no due as equal only to no due', () => {
    expect(sameDue(NO_DUE, null)).toBe(true);
    expect(sameDue(undefined, {})).toBe(true);
    expect(sameDue(NO_DUE, { dueOn: '2026-06-18' })).toBe(false);
    expect(sameDue(timed('2026-06-18', 0, 0), NO_DUE)).toBe(false);
  });

  it('sameDue never matches a whole-day due with a timed one, nor an unreadable due', () => {
    expect(sameDue({ dueOn: '2026-06-18' }, timed('2026-06-18', 0, 0))).toBe(false);
    expect(sameDue({ dueOn: '2026-02-30' }, { dueOn: '2026-02-30' })).toBe(false);
    expect(sameDue({ dueAt: 'not-a-date' }, { dueAt: 'not-a-date' })).toBe(false);
  });

  it('input values are empty for a missing or unparseable due', () => {
    expect(toDateInputValue(null)).toBe('');
    expect(toDateInputValue({ dueAt: 'not-a-date' })).toBe('');
    expect(toTimeInputValue(undefined)).toBe('');
  });

  it('dueFromText reads yyyy-mm-dd as a whole day and an instant as timed', () => {
    expect(dueFromText('2026-06-20')).toEqual({ dueOn: '2026-06-20', dueAt: null });
    expect(dueFromText('2026-06-20T09:00:00.000Z')).toEqual({ dueOn: null, dueAt: '2026-06-20T09:00:00.000Z' });
    expect(dueFromText('2026-13-01')).toBeNull();
    expect(dueFromText('soon')).toBeNull();
  });
});
