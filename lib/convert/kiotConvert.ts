import { parseComboSku } from "@/lib/waybill/kiotMap";

// Turns the rows of the report ("Báo cáo đối soát" exported to Excel and checked by hand) into the
// lines of the Kiot import file (ImportProductTemplate): one line per Mã hàng, with its quantity
// in Kiot units and its average price. Pure: no Excel, no database.
//
// A "Mã Kiot" in the report can be a combination, written like a SKU: "+" separates the Kiot
// products and "*n" says how many of one go into one unit sold ("HopMuc12A+TrongMuc12A*2"). The
// Kiot file has one line per Kiot product, so a row is cut into its products:
//  - a product written alone ("HopMuc12A", "HopMuc12A*2") is one line: quantity = SL × n, and
//    its money is the row's "Số tiền thanh toán" (the total of the whole row, not a unit price);
//  - a combination is split only when the rows ABOVE it give the price of its products: a product
//    that has one is priced at the average of those rows (total money ÷ total quantity), the one
//    that has none gets what is left. When that can't be worked out the combination stays whole.
// Lines of the same Mã hàng are then merged (quantities and money add up), so a price is the
// average over all of them and nothing is lost: the lines add up to the rows' total.

export interface ConvertInputRow {
  // Row number in the file the rows came from, for the lists of what was skipped.
  rowNumber: number;
  maKiot: string;
  // null when the cell is empty or not a number.
  quantity: number | null;
  amount: number | null;
}

export interface ConvertOptions {
  // Round each price to a whole đồng (the totals then differ by a few đồng, which the result
  // reports) instead of keeping the decimals.
  roundToDong: boolean;
}

export interface KiotLine {
  code: string;
  quantity: number;
  // The money this line stands for, exactly (before any rounding of the price).
  amount: number;
  unitPrice: number;
}

export type SkipReason = "no-code" | "no-amount" | "no-quantity";

export interface SkippedRow {
  rowNumber: number;
  maKiot: string;
  quantity: number | null;
  amount: number | null;
  reason: SkipReason;
}

export type CombinationReason = "no-earlier-price" | "several-unpriced" | "remainder-not-positive";

export interface CombinationNote {
  rowNumber: number;
  code: string;
  split: boolean;
  // Why it was left whole.
  reason?: CombinationReason;
}

export interface ConvertTotals {
  // The rows that were converted, and the rows that were not (see `skipped`).
  inputRows: number;
  inputQuantity: number;
  inputAmount: number;
  skippedRows: number;
  skippedAmount: number;
  outputLines: number;
  outputQuantity: number;
  // What the file adds up to: Σ price × quantity, with the prices as they are written in it.
  outputAmount: number;
  // outputAmount − the exact money of the rows: what rounding the prices moved the total by.
  roundingDifference: number;
}

export interface ConvertResult {
  lines: KiotLine[];
  skipped: SkippedRow[];
  // One note per row that was a combination, in the order of the rows.
  combos: CombinationNote[];
  totals: ConvertTotals;
}

interface Part {
  code: string;
  count: number;
}

const tidy = (text: string) => text.replace(/\s+/g, " ").trim();

// "A" → [A×1], "A*2" → [A×2], "A+B*2" → [A×1, B×2].
function partsOf(maKiot: string): Part[] {
  const parts = parseComboSku(maKiot);
  return parts ? parts.map((part) => ({ code: tidy(part.sku), count: part.count })) : [{ code: tidy(maKiot), count: 1 }];
}

interface RawLine {
  code: string;
  quantity: number;
  amount: number;
}

export function convertToKiot(rows: readonly ConvertInputRow[], options: ConvertOptions): ConvertResult {
  const skipped: SkippedRow[] = [];
  const combos: CombinationNote[] = [];
  const raw: RawLine[] = [];
  // What the rows above gave for a product written alone: money and quantity, summed.
  const priceBook = new Map<string, { amount: number; quantity: number }>();
  let inputRows = 0;
  let inputQuantity = 0;
  let inputAmount = 0;

  for (const row of rows) {
    const maKiot = tidy(row.maKiot);
    const reason: SkipReason | null =
      maKiot === "" ? "no-code" : row.amount === null ? "no-amount" : row.quantity === null || row.quantity <= 0 ? "no-quantity" : null;
    if (reason !== null) {
      skipped.push({ rowNumber: row.rowNumber, maKiot, quantity: row.quantity, amount: row.amount, reason });
      continue;
    }
    const sold = row.quantity as number;
    const amount = row.amount as number;
    inputRows += 1;
    inputQuantity += sold;
    inputAmount += amount;

    const parts = partsOf(maKiot);
    if (parts.length === 1) {
      const quantity = sold * parts[0].count;
      raw.push({ code: parts[0].code, quantity, amount });
      const book = priceBook.get(parts[0].code) ?? { amount: 0, quantity: 0 };
      priceBook.set(parts[0].code, { amount: book.amount + amount, quantity: book.quantity + quantity });
      continue;
    }

    const whole = (why: CombinationReason) => {
      raw.push({ code: maKiot, quantity: sold, amount });
      combos.push({ rowNumber: row.rowNumber, code: maKiot, split: false, reason: why });
    };
    const priced = parts.map((part) => priceBook.get(part.code) ?? null);
    const unpriced = priced.flatMap((book, index) => (book === null ? [index] : []));
    if (unpriced.length === parts.length) {
      whole("no-earlier-price");
      continue;
    }
    if (unpriced.length > 1) {
      whole("several-unpriced");
      continue;
    }
    // The part that takes what is left: the only one without a price, or the last one when all
    // of them have one.
    const carrier = unpriced.length === 1 ? unpriced[0] : parts.length - 1;
    const quantities = parts.map((part) => sold * part.count);
    const pricedAmounts = parts.map((_, index) => (index === carrier ? 0 : ((priced[index] as { amount: number; quantity: number }).amount / (priced[index] as { quantity: number }).quantity) * quantities[index]));
    const left = amount - pricedAmounts.reduce((sum, value) => sum + value, 0);
    if (!(left > 0)) {
      whole("remainder-not-positive");
      continue;
    }
    pricedAmounts[carrier] = left;
    parts.forEach((part, index) => raw.push({ code: part.code, quantity: quantities[index], amount: pricedAmounts[index] }));
    combos.push({ rowNumber: row.rowNumber, code: maKiot, split: true });
  }

  const merged = new Map<string, { quantity: number; amount: number }>();
  for (const line of raw) {
    const total = merged.get(line.code) ?? { quantity: 0, amount: 0 };
    merged.set(line.code, { quantity: total.quantity + line.quantity, amount: total.amount + line.amount });
  }
  const lines: KiotLine[] = [...merged].map(([code, total]) => {
    const unitPrice = total.amount / total.quantity;
    return { code, quantity: total.quantity, amount: total.amount, unitPrice: options.roundToDong ? Math.round(unitPrice) : unitPrice };
  });

  const exactAmount = lines.reduce((sum, line) => sum + line.amount, 0);
  const outputAmount = lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);
  return {
    lines,
    skipped,
    combos,
    totals: {
      inputRows,
      inputQuantity,
      inputAmount,
      skippedRows: skipped.length,
      skippedAmount: skipped.reduce((sum, row) => sum + (row.amount ?? 0), 0),
      outputLines: lines.length,
      outputQuantity: lines.reduce((sum, line) => sum + line.quantity, 0),
      outputAmount,
      roundingDifference: outputAmount - exactAmount,
    },
  };
}
