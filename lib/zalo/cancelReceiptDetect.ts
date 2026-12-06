// Shopee order ids in this app are consistently 14 alphanumeric characters
// starting with a digit (verified against every real id seen so far, e.g.
// "260621MB6WJXKM", "26090342NR0MSC", "260908G51VR6NQ" — the leading digit
// run isn't a fixed length, so the pattern is "14 chars, starts with a
// digit", not "N digits then M letters").
const ORDER_ID_RE = /\b\d[A-Z0-9]{13}\b/g;

// Tracking codes always start with the literal "SPXVN" prefix — digit count
// after it varies a little in the wild, so a range instead of a fixed count.
// Shopee also started appending a single trailing letter to some codes (e.g.
// "SPXVN06781167424A") — confirmed against real tracking_code values already
// in the DB. Without the optional [A-Z]? this entire code fails to match at
// all (the digit-run and the trailing letter are both \w, so no \b ever
// lands between them), which silently dropped every cancel-receipt
// confirmation for these orders — the root cause of a real production
// incident where the Zalo bridge stopped updating "Đơn hoàn huỷ" orders.
const TRACKING_CODE_RE = /\bSPXVN\d{8,15}[A-Z]?\b/gi;

// Orders not shipped via Shopee Express (no SPXVN code at all) carry a
// "Giao Hàng Nhanh" tracking code instead — always exactly 8 chars, "GY"
// prefix + 6 more alphanumeric chars (confirmed against every tracking_code
// and return_tracking_code already in the DB: 100% of non-SPXVN codes fit
// this shape, e.g. "GYRK89W4"). Missing this carrier entirely was the same
// class of bug as the SPXVN suffix above — a real confirmation message
// ("GYRK89W4 - chân - huỷ - đã nhận") silently matched zero orders.
const GHN_TRACKING_CODE_RE = /\bGY[A-Z0-9]{6}\b/gi;

// Viettel Post parcels of Shopee: "SHOPEEVTPVN" + digits, sometimes one trailing letter.
const VTP_TRACKING_CODE_RE = /\bSHOPEEVTPVN\d{8,20}[A-Z]?\b/gi;

// Every run of the message that could be some carrier's tracking code: 8 or more letters and
// digits (every code held so far is such a run) with at least one digit. The caller asks the
// database which of them it holds, so a new carrier needs no new pattern here.
export function trackingCodeCandidates(content: string): string[] {
  const runs = content.toUpperCase().match(/[A-Z0-9]{8,}/g) ?? [];
  return [...new Set(runs.filter((run) => /\d/.test(run)))];
}

// Staff typing a cancel-receipt update in the group may include the order
// id, the tracking code, or both, anywhere in a free-text message (not a
// structured format like the waybill PDF) — pull out every code found,
// deduplicated, uppercased for consistent matching against the DB. The patterns catch codes
// even before they sync in; `knownCodes` adds any other code the system already holds.
export function extractOrderCodes(content: string, knownCodes: ReadonlySet<string> = new Set()): string[] {
  const orderIds = content.match(ORDER_ID_RE) ?? [];
  const byPattern = [TRACKING_CODE_RE, GHN_TRACKING_CODE_RE, VTP_TRACKING_CODE_RE].flatMap((pattern) =>
    (content.match(pattern) ?? []).map((code) => code.toUpperCase())
  );
  const held = trackingCodeCandidates(content).filter((code) => knownCodes.has(code));
  return [...new Set([...orderIds, ...byPattern, ...held])];
}
