/**
 * Billing months, in the display zone (SMART_FILES_DISPLAY_TZ, else
 * America/Chicago): the same zone "Versions this month" uses on the Naevus side.
 * A month is the calendar month in that zone, so a use at 11:30 pm Central on the
 * 31st is that month's, even though it is already the 1st in UTC.
 */
import { DEFAULT_BILLING_TIME_ZONE } from "./catalog";

export function billingTimeZone(env: Record<string, string | undefined> = process.env): string {
  const tz = env.SMART_FILES_DISPLAY_TZ?.trim();
  if (tz) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      return tz;
    } catch {
      /* an unknown zone name falls back to the default, never to UTC */
    }
  }
  return DEFAULT_BILLING_TIME_ZONE;
}

function zonedParts(instant: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(instant);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute"), second: get("second") };
}

/** "2026-12" for an instant, in the billing zone. */
export function periodOf(now: Date | string | number = new Date(), timeZone = billingTimeZone()): string {
  const d = now instanceof Date ? now : new Date(now);
  const p = zonedParts(d, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}`;
}

/** Calendar day "2026-12-06" in the billing zone. */
export function dayOf(now: Date | string | number = new Date(), timeZone = billingTimeZone()): string {
  const d = now instanceof Date ? now : new Date(now);
  const p = zonedParts(d, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** The UTC instant at which local wall time (y-m-d 00:00) happens in `timeZone`. */
function zonedMidnightUtc(year: number, month: number, day: number, timeZone: string): Date {
  let guess = Date.UTC(year, month - 1, day, 0, 0, 0);
  // Two passes settle the offset, including across a DST change.
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(new Date(guess), timeZone);
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const wanted = Date.UTC(year, month - 1, day, 0, 0, 0);
    const diff = asUtc - wanted;
    if (diff === 0) break;
    guess -= diff;
  }
  return new Date(guess);
}

/** [start, end) of a "YYYY-MM" period as UTC instants. */
export function periodBounds(period: string, timeZone = billingTimeZone()): { start: Date; end: Date } {
  const m = /^(\d{4})-(\d{2})$/.exec(period);
  if (!m) throw new Error(`periodBounds: not a period: ${period}`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const ny = mo === 12 ? y + 1 : y;
  const nm = mo === 12 ? 1 : mo + 1;
  return { start: zonedMidnightUtc(y, mo, 1, timeZone), end: zonedMidnightUtc(ny, nm, 1, timeZone) };
}

export function previousPeriod(period: string): string {
  const [y, m] = period.split("-").map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

export function daysInPeriod(period: string): number {
  const [y, m] = period.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** The next bill date: the last day of this billing month (YYYY-MM-DD, billing zone). */
export function nextBillDate(now: Date = new Date(), timeZone = billingTimeZone()): string {
  const { end } = periodBounds(periodOf(now, timeZone), timeZone);
  return dayOf(new Date(end.getTime() - 1), timeZone);
}
