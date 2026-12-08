import { describe, it, expect } from "vitest";
import { convertToKiot, type ConvertInputRow } from "@/lib/convert/kiotConvert";

let rowNumber = 1;
const row = (maKiot: string, quantity: number | null, amount: number | null): ConvertInputRow => ({ rowNumber: (rowNumber += 1), maKiot, quantity, amount });
const exact = { roundToDong: false };
const byCode = <T extends { code: string }>(lines: T[], code: string) => lines.find((line) => line.code === code);

describe("convertToKiot: rows of one product", () => {
  it("merges rows of the same Mã hàng: quantities add up, the price is total ÷ quantity", () => {
    const { lines } = convertToKiot([row("HopMuc12A", 1, 75000), row("HopMuc12A", 2, 152000)], exact);

    expect(lines).toEqual([{ code: "HopMuc12A", quantity: 3, amount: 227000, unitPrice: 227000 / 3 }]);
  });

  it("splits a code written with * into the code and a quantity: HopMuc12A*2 sold 5 times is 10 HopMuc12A", () => {
    const { lines } = convertToKiot([row("HopMuc12A*2", 5, 756472)], exact);

    expect(lines).toEqual([{ code: "HopMuc12A", quantity: 10, amount: 756472, unitPrice: 75647.2 }]);
  });

  it("keeps a code that has spaces and accents, with its multiplier", () => {
    const { lines } = convertToKiot([row("1 MÓC TREO S ĐEN*12", 1, 18954)], exact);

    expect(lines).toEqual([{ code: "1 MÓC TREO S ĐEN", quantity: 12, amount: 18954, unitPrice: 18954 / 12 }]);
  });

  it("lists the lines in the order their Mã hàng first appears", () => {
    const { lines } = convertToKiot([row("B", 1, 10), row("A", 1, 20), row("B", 1, 30)], exact);

    expect(lines.map((line) => line.code)).toEqual(["B", "A"]);
  });
});

describe("convertToKiot: a combination such as HopMuc12A+TrongMuc12A*2", () => {
  it("splits it in two when the earlier rows give the price of one part: that part at their average, the other at what is left", () => {
    const result = convertToKiot([row("HopMuc12A", 1, 75000), row("HopMuc12A+TrongMuc12A*2", 1, 104000)], exact);

    expect(byCode(result.lines, "HopMuc12A")).toMatchObject({ quantity: 2, amount: 150000 });
    expect(byCode(result.lines, "TrongMuc12A")).toEqual({ code: "TrongMuc12A", quantity: 2, amount: 29000, unitPrice: 14500 });
    expect(result.lines.map((line) => line.code)).not.toContain("HopMuc12A+TrongMuc12A*2");
    expect(result.combos).toEqual([expect.objectContaining({ code: "HopMuc12A+TrongMuc12A*2", split: true })]);
  });

  it("averages the earlier rows by quantity, counting a *n row as n units", () => {
    // 70 000 for 1 and 150 000 for 2 units: 220 000 / 3 per unit.
    const { lines } = convertToKiot([row("A", 1, 70000), row("A*2", 1, 150000), row("A+B*2", 1, 100000)], exact);

    const average = 220000 / 3;
    expect(byCode(lines, "B")?.amount).toBeCloseTo(100000 - average, 6);
    expect(byCode(lines, "B")?.unitPrice).toBeCloseTo((100000 - average) / 2, 6);
  });

  it("scales both parts by the quantity sold", () => {
    const { lines } = convertToKiot([row("A", 1, 100), row("A+B*2", 2, 400)], exact);

    // A: 2 units at 100 = 200 · B: 4 units sharing the other 200.
    expect(byCode(lines, "A")).toMatchObject({ quantity: 3, amount: 300 });
    expect(byCode(lines, "B")).toEqual({ code: "B", quantity: 4, amount: 200, unitPrice: 50 });
  });

  it("leaves it whole when no earlier row has the price of any part", () => {
    const result = convertToKiot([row("A+B*2", 2, 400), row("A", 1, 100)], exact);

    expect(byCode(result.lines, "A+B*2")).toEqual({ code: "A+B*2", quantity: 2, amount: 400, unitPrice: 200 });
    expect(result.combos).toEqual([expect.objectContaining({ split: false, reason: "no-earlier-price" })]);
  });

  it("leaves it whole when more than one part has no earlier price", () => {
    const result = convertToKiot([row("A", 1, 100), row("A+B+C", 1, 300)], exact);

    expect(byCode(result.lines, "A+B+C")).toMatchObject({ quantity: 1, amount: 300 });
    expect(result.combos).toEqual([expect.objectContaining({ split: false, reason: "several-unpriced" })]);
  });

  it("leaves it whole when what is left for the other part is not positive", () => {
    const result = convertToKiot([row("A", 1, 100), row("A+B", 1, 90)], exact);

    expect(byCode(result.lines, "A+B")).toMatchObject({ quantity: 1, amount: 90 });
    expect(result.combos).toEqual([expect.objectContaining({ split: false, reason: "remainder-not-positive" })]);
  });

  it("gives what is left to the last part when every part has an earlier price", () => {
    const { lines } = convertToKiot([row("A", 1, 100), row("B", 1, 50), row("A+B", 1, 160)], exact);

    expect(byCode(lines, "A")).toMatchObject({ quantity: 2, amount: 200 });
    expect(byCode(lines, "B")).toMatchObject({ quantity: 2, amount: 110 });
  });

  it("does not take the price of a part from a row of its own split or from a later row", () => {
    const { lines } = convertToKiot([row("A+B", 1, 150), row("A", 1, 100), row("A+B", 1, 160)], exact);

    // The first combination is whole (nothing earlier); the second splits on the one A row, 100.
    expect(byCode(lines, "A+B")).toMatchObject({ quantity: 1, amount: 150 });
    expect(byCode(lines, "A")).toMatchObject({ quantity: 2, amount: 200 });
    expect(byCode(lines, "B")).toMatchObject({ quantity: 1, amount: 60 });
  });
});

describe("convertToKiot: rows that cannot be converted", () => {
  it("skips a row with no Mã Kiot, no amount or no quantity, and says why", () => {
    const rows = [row("", 1, 100), row("A", 1, null), row("A", null, 100), row("A", 0, 100), row("A", 1, 100)];

    const result = convertToKiot(rows, exact);

    expect(result.skipped.map((skipped) => skipped.reason)).toEqual(["no-code", "no-amount", "no-quantity", "no-quantity"]);
    expect(result.lines).toEqual([{ code: "A", quantity: 1, amount: 100, unitPrice: 100 }]);
    expect(result.totals).toMatchObject({ inputRows: 1, inputQuantity: 1, inputAmount: 100, skippedRows: 4, skippedAmount: 300 });
  });
});

describe("convertToKiot: totals and rounding", () => {
  it("keeps the total of the input: what the lines add up to is what the rows added up to", () => {
    const rows = [row("A", 1, 75571), row("A*2", 5, 756472), row("A+B*2", 1, 104674), row("C*3", 2, 27397)];

    const { totals } = convertToKiot(rows, exact);

    expect(totals.inputAmount).toBe(75571 + 756472 + 104674 + 27397);
    expect(totals.outputAmount).toBeCloseTo(totals.inputAmount, 6);
    expect(totals.roundingDifference).toBeCloseTo(0, 6);
  });

  it("rounds each price to a whole đồng and reports what the rounding moved the total by", () => {
    const { lines, totals } = convertToKiot([row("A*2", 5, 756472)], { roundToDong: true });

    expect(lines[0].unitPrice).toBe(75647);
    expect(totals).toMatchObject({ outputQuantity: 10, outputAmount: 756470, roundingDifference: -2 });
  });

  it("converts the real sample of the user's sheet: 2 combinations split, nothing lost", () => {
    // "mẫu import": Mã Kiot, SL, Số tiền thanh toán (41 rows, the two HopMuc12A+TrongMuc12A*2 among them).
    const sample: [string, number, number][] = [
      ["HopMuc12A", 1, 75571], ["HopMuc12A", 1, 75571], ["HopMuc12A", 1, 75571], ["HopMuc12A", 1, 75571], ["HopMuc12A*2", 5, 756472],
      ["HopMuc12A*2", 1, 151294], ["HopMuc12A", 1, 75571], ["HopMuc12A", 1, 75571], ["HopMuc12A", 2, 151142], ["HopMuc12A*2", 1, 151294],
      ["1 MÓC TREO S ĐEN*12", 1, 18954], ["HopMuc12A", 1, 75571], ["HopMuc12A*2", 1, 151294], ["HopMuc12A", 1, 75571], ["HopMuc12A*2", 1, 151294],
      ["HopMuc12A*2", 1, 151294], ["GangTay_Long_Cuu*2", 1, 9118], ["HopMuc12A*2", 1, 151294], ["HopMuc12A", 1, 75571], ["HopMuc12A", 1, 75571],
      ["HopMuc12A*2", 1, 151294], ["HopMuc12A", 1, 75571], ["HopMuc12A", 1, 75571], ["HopMuc12A+TrongMuc12A*2", 1, 104674], ["HopMuc12A", 1, 75571],
      ["GangTay_Long_Cuu*2", 1, 18330], ["GangTay_Long_Cuu*2", 1, 9118], ["HopMuc12A", 1, 75571], ["HopMuc12A", 1, 83850], ["GangTay_Long_Cuu*2", 1, 9118],
      ["HopMuc12A*2", 2, 302589], ["GangTay_Long_Cuu*3", 1, 13699], ["HopMuc12A", 1, 75571], ["GangTay_Long_Cuu*2", 1, 9118], ["HopMuc12A+TrongMuc12A*2", 1, 104674],
      ["HopMuc12A", 2, 151142], ["GangTay_Long_Cuu*2", 1, 18330], ["HopMuc12A", 1, 75774], ["HopMuc12A*2", 1, 151684], ["HopMuc12A", 1, 75774], ["HopMuc12A*2", 1, 167700],
    ];

    const result = convertToKiot(sample.map(([code, quantity, amount]) => row(code, quantity, amount)), { roundToDong: true });

    expect(result.totals.inputAmount).toBe(4423883);
    expect(result.combos.map((combo) => combo.split)).toEqual([true, true]);
    expect(result.lines.map((line) => line.code)).toEqual(["HopMuc12A", "1 MÓC TREO S ĐEN", "GangTay_Long_Cuu", "TrongMuc12A"]);
    expect(byCode(result.lines, "TrongMuc12A")?.quantity).toBe(4);
    expect(result.lines.every((line) => !/[*+]/.test(line.code))).toBe(true);
    // Rounding a price to the đồng moves a line by at most half a đồng per unit; the unrounded
    // total is exactly the input's.
    expect(Math.abs(result.totals.roundingDifference)).toBeLessThanOrEqual(0.5 * result.totals.outputQuantity);
    expect(convertToKiot(sample.map(([code, quantity, amount]) => row(code, quantity, amount)), exact).totals.outputAmount).toBeCloseTo(4423883, 4);
  });
});
