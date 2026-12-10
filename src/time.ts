import type { Messages } from "./i18n";

/**
 * Wall-clock formatting for the human, and the one time-zone question the Worker asks itself
 * ("is it 8 o'clock in Berlin?").
 *
 * Two different clocks live here on purpose:
 *   - Everything the human READS is formatted with `Messages.timeFormat` (locale + time zone of the
 *     deployment's UI language), so a dictionary decides how a timestamp looks.
 *   - The daily reminder SCHEDULE is Europe/Berlin, hard-coded. The two Cron Triggers in
 *     wrangler.jsonc ("0 6" and "0 7" UTC) are what make 08:00 local work in winter and in summer,
 *     and they only add up for a UTC+1/UTC+2 zone. Making the hour configurable without changing
 *     the crons would silently send at the wrong time, so it stays Berlin and is documented.
 */

const BERLIN = "Europe/Berlin";

const FORMATTERS = new Map<string, Intl.DateTimeFormat>();

/** One cached formatter per (kind, locale, time zone); building Intl formatters is the expensive part. */
function formatter(kind: string, locale: string, timeZone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${kind}\u0000${locale}\u0000${timeZone}`;
  let found = FORMATTERS.get(key);
  if (!found) {
    found = new Intl.DateTimeFormat(locale, { timeZone, ...options });
    FORMATTERS.set(key, found);
  }
  return found;
}

/** "08.12.2026, 12:00 Uhr" / "08/12/2026, 12:00" (empty for null), used for stored timestamps everywhere in the UI. */
export function formatTime(m: Messages, ms: number | null): string {
  if (ms === null) return "";
  const { locale, timeZone } = m.timeFormat;
  const fmt = formatter("time", locale, timeZone, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return m.time(fmt.format(new Date(ms)));
}

/** "Fr., 11.12., 14:00 Uhr": a deadline is read as a weekday plus a time, not as a full date. */
export function formatDeadline(m: Messages, ms: number): string {
  const { locale, timeZone } = m.timeFormat;
  const fmt = formatter("deadline", locale, timeZone, {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return m.time(fmt.format(new Date(ms)));
}

const WEEK_MS = 7 * 24 * 3_600_000;

/**
 * How the human names a past day: the weekday inside the last week ("Mo."), the date before that
 * ("01.12."). Some ICU builds abbreviate without the trailing dot, so the language's dictionary
 * decides whether one is added (German writes "Mo.", English writes "Mon").
 */
export function dayLabel(m: Messages, ms: number, now: number): string {
  const { locale, timeZone } = m.timeFormat;
  if (now - ms >= WEEK_MS) {
    return formatter("dayMonth", locale, timeZone, { day: "2-digit", month: "2-digit" }).format(new Date(ms));
  }
  return m.weekday(formatter("weekday", locale, timeZone, { weekday: "short" }).format(new Date(ms)));
}

const BERLIN_DAY_KEY = new Intl.DateTimeFormat("en-CA", { timeZone: BERLIN, year: "numeric", month: "2-digit", day: "2-digit" });

/** The Berlin calendar day of an instant as "YYYY-MM-DD" (key of the daily reminder; never localized). */
export function berlinDayKey(ms: number): string {
  const parts = BERLIN_DAY_KEY.formatToParts(new Date(ms));
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

const BERLIN_HOUR = new Intl.DateTimeFormat("de-DE", { timeZone: BERLIN, hour: "2-digit", hourCycle: "h23" });

/**
 * The hour of the day in Berlin (0-23) for an instant. Read from the formatted parts, not from the
 * whole string: locales decorate the hour ("08 Uhr") and a bare parse would give NaN.
 */
export function berlinHour(ms: number): number {
  const hour = BERLIN_HOUR.formatToParts(new Date(ms)).find((part) => part.type === "hour")?.value;
  return hour === undefined ? -1 : Number(hour) % 24;
}
