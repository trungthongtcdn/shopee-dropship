import { describe, it, expect } from "vitest";
import {
  dateInputToIso,
  parseVnDatetimeLocal,
  vnDateText,
  vnDatetimeLocalText,
  vnDayEnd,
  vnDayNoon,
  vnDayStart,
} from "@/lib/format/vnTime";

describe("vnDayStart / vnDayEnd", () => {
  it("is the first and the last millisecond of that day in Vietnam (UTC+7)", () => {
    expect(vnDayStart("2026-10-31")?.toISOString()).toBe("2026-10-30T17:00:00.000Z");
    expect(vnDayEnd("2026-10-31")?.toISOString()).toBe("2026-10-31T16:59:59.999Z");
  });

  it("puts an order confirmed at 06:00 on 31/10 in Vietnam inside 31/10, not 30/10", () => {
    const confirmed = new Date("2026-10-30T23:00:00.000Z");
    expect(confirmed >= vnDayStart("2026-10-31")! && confirmed <= vnDayEnd("2026-10-31")!).toBe(true);
    expect(confirmed >= vnDayStart("2026-10-30")! && confirmed <= vnDayEnd("2026-10-30")!).toBe(false);
  });

  it("crosses month and year ends and leap days", () => {
    expect(vnDayEnd("2026-12-31")?.toISOString()).toBe("2026-12-31T16:59:59.999Z");
    expect(vnDayStart("2027-01-01")?.toISOString()).toBe("2026-12-31T17:00:00.000Z");
    expect(vnDayStart("2028-02-29")?.toISOString()).toBe("2028-02-28T17:00:00.000Z");
  });

  it("answers null for text that is not a real yyyy-mm-dd date", () => {
    for (const text of ["", "garbage", "2026-02-30", "2026-13-01", "31/10/2026", "2026-1-1", "2026-10-31T10:00"]) {
      expect(vnDayStart(text)).toBeNull();
      expect(vnDayEnd(text)).toBeNull();
      expect(vnDayNoon(text)).toBeNull();
    }
  });
});

describe("vnDayNoon", () => {
  it("is 12:00 in Vietnam, which reads as the same date in UTC too", () => {
    expect(vnDayNoon("2026-10-31")?.toISOString()).toBe("2026-10-31T05:00:00.000Z");
  });
});

describe("vnDateText / vnDatetimeLocalText", () => {
  it("reads an instant as the Vietnamese date, not the UTC one", () => {
    expect(vnDateText(new Date("2026-10-31T20:00:00.000Z"))).toBe("2026-11-01");
    expect(vnDateText(new Date("2026-10-31T16:59:59.999Z"))).toBe("2026-10-31");
    expect(vnDateText(new Date("2026-10-31T17:00:00.000Z"))).toBe("2026-11-01");
  });

  it("reads an instant as Vietnamese date and time for a datetime-local box", () => {
    expect(vnDatetimeLocalText(new Date("2026-10-31T01:59:54.564Z"))).toBe("2026-10-31T08:59");
    expect(vnDatetimeLocalText(new Date("2026-10-31T20:05:00.000Z"))).toBe("2026-11-01T03:05");
  });
});

describe("parseVnDatetimeLocal", () => {
  it("reads the box as Vietnam time whatever the browser's timezone is", () => {
    expect(parseVnDatetimeLocal("2026-10-31T08:59")?.toISOString()).toBe("2026-10-31T01:59:00.000Z");
    expect(parseVnDatetimeLocal("2026-11-01T03:05")?.toISOString()).toBe("2026-10-31T20:05:00.000Z");
  });

  it("is the inverse of vnDatetimeLocalText", () => {
    const at = new Date("2026-10-31T20:05:00.000Z");
    expect(parseVnDatetimeLocal(vnDatetimeLocalText(at))?.toISOString()).toBe(at.toISOString());
  });

  it("answers null for empty or impossible values", () => {
    for (const text of ["", "2026-10-31", "2026-10-31T25:00", "2026-02-30T10:00", "nope"]) {
      expect(parseVnDatetimeLocal(text)).toBeNull();
    }
  });
});

describe("dateInputToIso", () => {
  it("keeps the stored time when the date was not changed", () => {
    expect(dateInputToIso("2026-11-01", "2026-10-31T20:00:00.000Z")).toBe("2026-10-31T20:00:00.000Z");
  });

  it("stores noon in Vietnam for a date that was changed or newly picked", () => {
    expect(dateInputToIso("2026-11-02", "2026-10-31T20:00:00.000Z")).toBe("2026-11-02T05:00:00.000Z");
    expect(dateInputToIso("2026-11-02", null)).toBe("2026-11-02T05:00:00.000Z");
  });

  it("clears the value when the box is emptied", () => {
    expect(dateInputToIso("", "2026-10-31T20:00:00.000Z")).toBeNull();
  });
});
