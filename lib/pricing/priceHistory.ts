import { vnDateText } from "@/lib/format/vnTime";

// The price of a SKU changes over time and an order is owed the price of the day it was placed.
// A SKU's history is the list of dates from which each price applied.

// The first known price covers every earlier order.
export const BASE_DATE = "2000-01-01";

export interface PricePoint {
  effectiveFrom: string; // yyyy-mm-dd, giờ Việt Nam
  collectPrice: number;
  // The "THỜI GIAN ÁP DỤNG" cell as last seen, so that a date left over from an earlier change can
  // be told apart from one just written.
  sheetDate: string;
}

export interface PriceSeen {
  price: number;
  sheetDate: string; // "" when the cell is empty or the sheet has no such column
  today: string;
}

const byDate = (a: PricePoint, b: PricePoint) => a.effectiveFrom.localeCompare(b.effectiveFrom);

// The history after the price sheet has been seen once more. A newly written date means "this price
// applies from that day", whether the price changed just now or earlier; without one a new price
// applies from the day it is first seen.
export function recordPrice(history: PricePoint[], seen: PriceSeen): PricePoint[] {
  const { price, sheetDate, today } = seen;
  if (history.length === 0) return [{ effectiveFrom: BASE_DATE, collectPrice: price, sheetDate }];

  const sorted = [...history].sort(byDate);
  const latest = sorted[sorted.length - 1];
  const newDate = sheetDate !== "" && sheetDate !== latest.sheetDate ? sheetDate : null;
  const samePrice = price === latest.collectPrice;

  // Nothing to re-date: the same price with no new date, or a SKU that never had another price.
  if (samePrice && (newDate === null || latest.effectiveFrom === BASE_DATE)) {
    return [...sorted.slice(0, -1), { ...latest, sheetDate }];
  }

  const from = newDate ?? (today > latest.effectiveFrom ? today : latest.effectiveFrom);
  const kept = sorted.filter((point) => point.effectiveFrom < from && !(samePrice && point === latest));
  const before = kept[kept.length - 1];
  if (before && before.collectPrice === price) return [...kept.slice(0, -1), { ...before, sheetDate }];
  return [...kept, { effectiveFrom: from, collectPrice: price, sheetDate }];
}

// The price in force on a day; an order without a date gets the latest one.
export function priceOn(history: PricePoint[], date: string | null): number | null {
  if (history.length === 0) return null;
  const sorted = [...history].sort(byDate);
  if (date === null) return sorted[sorted.length - 1].collectPrice;
  const inForce = sorted.filter((point) => point.effectiveFrom <= date);
  return (inForce[inForce.length - 1] ?? sorted[0]).collectPrice;
}

const DMY_RE = /^(\d{1,2})([/-])(\d{1,2})\2(\d{2}|\d{4})$/;

// The "THỜI GIAN ÁP DỤNG" cell as a yyyy-mm-dd Vietnamese date. A date cell arrives from Apps
// Script as an ISO instant; a typed one is day-month-year (dd-mm-yyyy, or with slashes), which
// `new Date` would read the American way, so it is taken apart by hand. Anything else counts as
// no date.
export function sheetDateText(value: string | number | undefined): string {
  if (typeof value !== "string") return "";
  const text = value.trim();

  const dmy = DMY_RE.exec(text);
  if (dmy) {
    const year = dmy[4].length === 2 ? 2000 + Number(dmy[4]) : Number(dmy[4]);
    const month = Number(dmy[3]);
    const day = Number(dmy[1]);
    const date = new Date(Date.UTC(year, month - 1, day));
    const real = date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
    return real ? date.toISOString().slice(0, 10) : "";
  }

  if (!/^\d{4}-\d{2}-\d{2}/.test(text)) return "";
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? "" : vnDateText(date);
}
