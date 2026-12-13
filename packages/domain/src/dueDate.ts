import { dayOf, fmtDay, fmtInstant, parseDay, today } from '@danbro96/lupira-domain-core/temporal';

// A due is a whole local day (`dueOn`, `yyyy-mm-dd`) or an instant (`dueAt`, ISO); at most one is set.
// Days and instants parse to Temporal here; the wire and the mirror keep the strings.

const TIME = /^(\d{1,2}):(\d{2})/;

export interface Due {
  dueOn: string | null;
  dueAt: string | null;
}

/** The due fields an item carries, whichever shape it comes in. */
export interface DueFields {
  dueOn?: string | null;
  dueAt?: string | null;
}

/** "Now" and the zone days are read in; both default to the device's. Tests pass fixed values. */
export interface Clock {
  now?: Temporal.Instant;
  zone?: string;
}

export const NO_DUE: Due = { dueOn: null, dueAt: null };

const pad = (n: number) => String(n).padStart(2, '0');

// Lenient on purpose: imported text may be any date `Date` reads, not only ISO.
function instantOf(dueAt: string): Temporal.Instant | null {
  const ms = Date.parse(dueAt);
  return Number.isNaN(ms) ? null : Temporal.Instant.fromEpochMilliseconds(ms);
}

// Years outside 1000–2999 are a year still being typed, not a due.
const readDay = (text: string): Temporal.PlainDate | null => (/^[12]/.test(text) ? parseDay(text) : null);

const isoInstant = (at: Temporal.Instant) => at.toString({ fractionalSecondDigits: 3 });

/** Whole-day due on a calendar day. */
export function dueOnDay(day: Temporal.PlainDate): Due {
  return { dueOn: day.toString(), dueAt: null };
}

/** Whole-day due `days` from today (0 = today, 1 = tomorrow, …). */
export function dueInDays(days: number, { now, zone }: Clock = {}): Due {
  return dueOnDay(today(zone, now).add({ days }));
}

/** Whole-day due on the next upcoming Saturday. */
export function dueNextWeekend({ now, zone }: Clock = {}): Due {
  const day = today(zone, now);
  return dueOnDay(day.add({ days: (6 - day.dayOfWeek + 7) % 7 || 7 })); // always 1..7 ahead
}

/** Timed due at `hours:minutes` on `day`, in `zone`. */
export function dueAtTime(day: Temporal.PlainDate, hours: number, minutes: number, zone?: string): Due {
  const at = day.toZonedDateTime({ timeZone: zone ?? Temporal.Now.timeZoneId(), plainTime: { hour: hours, minute: minutes } });
  return { dueOn: null, dueAt: isoInstant(at.toInstant()) };
}

/** The calendar day a due falls on: its own day, or the day a timed due's instant lands on. Null when there's none. */
export function dueDayOf(due: DueFields | null | undefined, zone?: string): Temporal.PlainDate | null {
  if (due?.dueOn) return readDay(due.dueOn);
  const at = due?.dueAt ? instantOf(due.dueAt) : null;
  return at ? dayOf(at, zone) : null;
}

/** The due as an instant: the start of a whole-day due's day, the instant of a timed one. Null when there's none. */
export function dueInstantOf(due: DueFields | null | undefined, zone?: string): Temporal.Instant | null {
  if (due?.dueOn) {
    const day = readDay(due.dueOn);
    return day ? day.toZonedDateTime(zone ?? Temporal.Now.timeZoneId()).toInstant() : null;
  }
  return due?.dueAt ? instantOf(due.dueAt) : null;
}

/** The due moved to `day`, keeping a timed due's time of day. */
export function withDay(due: DueFields | null | undefined, day: Temporal.PlainDate, zone?: string): Due {
  const at = due?.dueAt ? instantOf(due.dueAt) : null;
  if (!at) return dueOnDay(day);
  const time = at.toZonedDateTimeISO(zone ?? Temporal.Now.timeZoneId());
  return dueAtTime(day, time.hour, time.minute, zone);
}

/** Whether two dues fall on the same day or instant; a whole-day due never equals a timed one, and no due equals none. */
export function sameDue(a: DueFields | null | undefined, b: DueFields | null | undefined): boolean {
  if (a?.dueOn || b?.dueOn) {
    const x = a?.dueOn ? readDay(a.dueOn) : null;
    const y = b?.dueOn ? readDay(b.dueOn) : null;
    return x != null && y != null && x.equals(y);
  }
  if (a?.dueAt || b?.dueAt) {
    const x = a?.dueAt ? instantOf(a.dueAt) : null;
    const y = b?.dueAt ? instantOf(b.dueAt) : null;
    return x != null && y != null && x.equals(y);
  }
  return true;
}

/** A due from `<input type="date">` and `<input type="time">` values: no date is no due, no time a whole day.
 *  Null while the date is unreadable, as when a year is still being typed. */
export function dueFromInputs(date: string, time: string, zone?: string): Due | null {
  if (!date) return NO_DUE;
  const day = readDay(date);
  if (!day) return null;
  const t = TIME.exec(time);
  return t ? dueAtTime(day, Number(t[1]), Number(t[2]), zone) : dueOnDay(day);
}

/** A `yyyy-mm-dd` text as a whole-day due, any other parseable date as a timed one; null when unreadable. */
export function dueFromText(text: string): Due | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return readDay(text) ? { dueOn: text, dueAt: null } : null;
  const at = instantOf(text);
  return at ? { dueOn: null, dueAt: isoInstant(at) } : null;
}

function dayLabel(day: Temporal.PlainDate, now: Temporal.PlainDate): string {
  const diffDays = day.since(now, { largestUnit: 'days' }).days;
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Tomorrow';
  if (diffDays === -1) return 'Yesterday';
  return fmtDay(day, { month: 'short', day: 'numeric' });
}

/** Human label for a due (with its time when timed), plus whether it's past: a whole-day due once its day has
 *  ended, a timed one once its instant has. Null when there's no due. */
export function formatDue(due: DueFields | null | undefined, { now = Temporal.Now.instant(), zone }: Clock = {}): { label: string; overdue: boolean } | null {
  const todayDay = today(zone, now);
  if (due?.dueOn) {
    const day = readDay(due.dueOn);
    return day ? { label: dayLabel(day, todayDay), overdue: Temporal.PlainDate.compare(day, todayDay) < 0 } : null;
  }
  const at = due?.dueAt ? instantOf(due.dueAt) : null;
  if (!at) return null;
  const time = fmtInstant(at, zone, { hour: '2-digit', minute: '2-digit' });
  return { label: `${dayLabel(dayOf(at, zone), todayDay)} ${time}`, overdue: Temporal.Instant.compare(at, now) < 0 };
}

/** `<input type="date">` value (local `yyyy-mm-dd`) for a due; empty when there's none. */
export function toDateInputValue(due: DueFields | null | undefined, zone?: string): string {
  return dueDayOf(due, zone)?.toString() ?? '';
}

/** `<input type="time">` value (local `HH:mm`) for a timed due; empty for a whole-day due or none. */
export function toTimeInputValue(due: DueFields | null | undefined, zone?: string): string {
  const at = due?.dueAt ? instantOf(due.dueAt) : null;
  if (!at) return '';
  const time = at.toZonedDateTimeISO(zone ?? Temporal.Now.timeZoneId());
  return `${pad(time.hour)}:${pad(time.minute)}`;
}
