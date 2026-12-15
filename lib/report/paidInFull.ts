import { PRIMARY_SLUG } from "@/lib/shops/slug";

// Orders a shop placed before one of these Vietnamese days (yyyy-mm-dd, exclusive) count as paid in
// full on the Report page. The price they are compared with is not known for those weeks: the
// shop's prices changed several times before the app began keeping a price history, so the money
// that came in differs from today's price and says nothing about whether it was paid. Decided with
// the user on 2026-12-15: no further digging into that history.
const PAID_IN_FULL_BEFORE: Record<string, string> = {
  shop_2: "2026-11-10",
};

export function paidInFullBefore(slug: string): string | null {
  if (slug === PRIMARY_SLUG) return null;
  return PAID_IN_FULL_BEFORE[slug] ?? null;
}
