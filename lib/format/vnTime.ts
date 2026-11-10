// Every calendar day and clock time the app reads or writes is giờ Việt Nam. The server runs in UTC
// and the browser can be anywhere, so nothing here leans on either clock: Vietnam has no daylight
// saving (a fixed UTC+7), which makes a Vietnamese day a fixed 24-hour window we can compute by hand.
//
// Pure and free of Node APIs, so the browser forms and the server filters share the same rules.

export const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME_LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

// The UTC milliseconds of the given wall-clock fields read as if they were UTC; null when they
// are not a real date and time (2026-02-30, 25:00, …).
function wallClockMs(year: number, month: number, day: number, hour = 0, minute = 0): number | null {
  const ms = Date.UTC(year, month - 1, day, hour, minute);
  const check = new Date(ms);
  const real =
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day &&
    check.getUTCHours() === hour &&
    check.getUTCMinutes() === minute;
  return real ? ms : null;
}

function dayMs(text: string): number | null {
  const match = DATE_RE.exec(text.trim());
  return match ? wallClockMs(Number(match[1]), Number(match[2]), Number(match[3])) : null;
}

// "2026-10-31" -> the first instant of that day in Vietnam (30/10 17:00 UTC). Null for anything
// that is not a real yyyy-mm-dd date.
export function vnDayStart(text: string): Date | null {
  const ms = dayMs(text);
  return ms === null ? null : new Date(ms - VN_OFFSET_MS);
}

// "2026-10-31" -> the last millisecond of that day in Vietnam (31/10 16:59:59.999 UTC).
export function vnDayEnd(text: string): Date | null {
  const ms = dayMs(text);
  return ms === null ? null : new Date(ms + 24 * 60 * 60 * 1000 - 1 - VN_OFFSET_MS);
}

// "2026-10-31" -> noon of that day in Vietnam: the instant to store when only a date was picked, as
// it reads as that same date in Vietnam time and in UTC.
export function vnDayNoon(text: string): Date | null {
  const ms = dayMs(text);
  return ms === null ? null : new Date(ms + 12 * 60 * 60 * 1000 - VN_OFFSET_MS);
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

// The Vietnamese calendar date of an instant, as yyyy-mm-dd (what an <input type="date"> holds).
export function vnDateText(value: Date): string {
  const shifted = new Date(value.getTime() + VN_OFFSET_MS);
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`;
}

// The Vietnamese date and time of an instant, as yyyy-mm-ddThh:mm (what an
// <input type="datetime-local"> holds).
export function vnDatetimeLocalText(value: Date): string {
  const shifted = new Date(value.getTime() + VN_OFFSET_MS);
  return `${vnDateText(value)}T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
}

// What an <input type="datetime-local"> holds, read as Vietnam time whatever the browser's own
// timezone is. Null when it is empty or not a real date and time.
export function parseVnDatetimeLocal(text: string): Date | null {
  const match = DATETIME_LOCAL_RE.exec(text.trim());
  if (!match) return null;
  const ms = wallClockMs(Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4]), Number(match[5]));
  return ms === null ? null : new Date(ms - VN_OFFSET_MS);
}

// An <input type="date"> edit turned back into the instant to save. A date left as it was keeps the
// exact time already stored; a changed one becomes noon of that day in Vietnam. Empty clears it.
export function dateInputToIso(text: string, original: string | null): string | null {
  if (!text) return null;
  if (original && vnDateText(new Date(original)) === text) return original;
  return vnDayNoon(text)?.toISOString() ?? null;
}
