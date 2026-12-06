import { describe, it, expect } from "vitest";
import { extractOrderCodes, trackingCodeCandidates } from "@/lib/zalo/cancelReceiptDetect";

describe("extractOrderCodes", () => {
  it("finds a bare order id", () => {
    expect(extractOrderCodes("260621MB6WJXKM")).toEqual(["260621MB6WJXKM"]);
  });

  it("finds an order id inside a sentence", () => {
    expect(extractOrderCodes("shop ơi đơn 260621MB6WJXKM đã nhận hàng huỷ rồi nhé")).toEqual(["260621MB6WJXKM"]);
  });

  it("finds a bare tracking code and uppercases it", () => {
    expect(extractOrderCodes("spxvn068985623989")).toEqual(["SPXVN068985623989"]);
  });

  it("finds a tracking code with the trailing letter suffix Shopee now appends", () => {
    expect(extractOrderCodes("SPXVN06781167424A - XO,2 L - huỷ -đã nhận")).toEqual(["SPXVN06781167424A"]);
  });

  it("finds a Giao Hàng Nhanh tracking code (GY prefix, no SPXVN) and uppercases it", () => {
    expect(extractOrderCodes("GYRK89W4 - chân - huỷ - đã nhận")).toEqual(["GYRK89W4"]);
  });

  it("finds a lowercase GHN tracking code inside a sentence", () => {
    expect(extractOrderCodes("shop ơi mã gyrk89w4 đã nhận hàng huỷ rồi nhé")).toEqual(["GYRK89W4"]);
  });

  it("finds both an order id and a tracking code in the same message", () => {
    const content = "Đã nhận huỷ đơn 260621MB6WJXKM, mã vận đơn SPXVN068985623989 nhé shop";
    expect(extractOrderCodes(content)).toEqual(["260621MB6WJXKM", "SPXVN068985623989"]);
  });

  it("finds multiple order ids in one message", () => {
    const content = "Nhận huỷ mấy đơn này: 260621MB6WJXKM 260920HNF4JUM6 26090342NR0MSC";
    expect(extractOrderCodes(content)).toEqual(["260621MB6WJXKM", "260920HNF4JUM6", "26090342NR0MSC"]);
  });

  it("dedupes a code repeated in the same message", () => {
    expect(extractOrderCodes("260621MB6WJXKM ... 260621MB6WJXKM")).toEqual(["260621MB6WJXKM"]);
  });

  it("returns an empty array for a message with no recognizable code", () => {
    expect(extractOrderCodes("shop ơi khi nào có hàng mới")).toEqual([]);
  });

  it("does not match a run of letters/digits shorter than a real code", () => {
    expect(extractOrderCodes("mã ABC123")).toEqual([]);
  });

  it("finds a Shopee Viettel Post code, with or without a trailing letter", () => {
    expect(extractOrderCodes("SHOPEEVTPVN2659200381335 đã nhận")).toEqual(["SHOPEEVTPVN2659200381335"]);
    expect(extractOrderCodes("shopeevtpvn260294364490s - nhận rồi")).toEqual(["SHOPEEVTPVN260294364490S"]);
  });

  it("finds a code of any other carrier when the system holds it", () => {
    const known = new Set(["GRQ7H984", "EA340032044VN"]);
    expect(extractOrderCodes("grq7h984 - ghế - đã nhận\nEA340032044VN", known)).toEqual(["GRQ7H984", "EA340032044VN"]);
  });

  it("leaves a word of an unknown format alone when the system does not hold it", () => {
    expect(extractOrderCodes("GRQ7H984 đã nhận", new Set(["EA340032044VN"]))).toEqual([]);
  });

  it("lists a code once when it is both a known format and held", () => {
    expect(extractOrderCodes("GYRK89W4", new Set(["GYRK89W4"]))).toEqual(["GYRK89W4"]);
  });
});

describe("trackingCodeCandidates", () => {
  it("offers every run of 8 or more letters and digits that has a digit, upper-cased, once", () => {
    expect(trackingCodeCandidates("grq7h984, EA340032044VN/GRQ7H984 đã nhận 12 cái ABCDEFGHIJ")).toEqual(["GRQ7H984", "EA340032044VN"]);
  });
});
