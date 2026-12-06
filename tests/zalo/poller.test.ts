import { describe, it, expect } from "vitest";
import { planFromMessages, type PollState } from "@/lib/zalo/poller";
import type { ZaloMessage } from "@/lib/zalo/bridge";

const EMPTY_STATE: PollState = { pendingPdfUrl: null, pendingPdfMsgId: null };

function msg(overrides: Partial<ZaloMessage> & { msg_id: string }): ZaloMessage {
  return {
    from_uid: "u1",
    from_name: "Đối tác",
    is_self: false,
    content: "",
    ts: 1,
    ...overrides,
  };
}

describe("planFromMessages", () => {
  it("produces a confirmation when a pdf link is followed by the confirm phrase", () => {
    const messages = [
      msg({ msg_id: "1", content: "link: https://example.com/waybill.pdf" }),
      msg({ msg_id: "2", from_name: "Nhân viên A", content: "Đã in 3 đơn" }),
    ];
    const result = planFromMessages(messages, EMPTY_STATE);

    expect(result.confirmations).toEqual([
      { pdfUrl: "https://example.com/waybill.pdf", confirmedByName: "Nhân viên A", confirmedAt: 1 },
    ]);
    expect(result.state).toEqual(EMPTY_STATE);
    expect(result.lastMsgId).toBe("2");
  });

  it("ignores a confirm phrase with no pending pdf link", () => {
    const messages = [msg({ msg_id: "1", content: "Đã in 3 đơn" })];
    const result = planFromMessages(messages, EMPTY_STATE);

    expect(result.confirmations).toEqual([]);
    expect(result.state).toEqual(EMPTY_STATE);
  });

  it("processes is_self messages too (the bridge is read-only, and the operator's own account is usually the one logged in)", () => {
    const messages = [
      msg({ msg_id: "1", is_self: true, content: "link: https://example.com/waybill.pdf" }),
      msg({ msg_id: "2", is_self: true, from_name: "Luân", content: "Đã in 3 đơn" }),
    ];
    const result = planFromMessages(messages, EMPTY_STATE);

    expect(result.confirmations).toEqual([
      { pdfUrl: "https://example.com/waybill.pdf", confirmedByName: "Luân", confirmedAt: 1 },
    ]);
    expect(result.state.pendingPdfUrl).toBeNull();
  });

  it("a newer pdf link replaces an older unconfirmed one", () => {
    const messages = [
      msg({ msg_id: "1", content: "https://example.com/old.pdf" }),
      msg({ msg_id: "2", content: "https://example.com/new.pdf" }),
      msg({ msg_id: "3", content: "Đã in 3 đơn" }),
    ];
    const result = planFromMessages(messages, EMPTY_STATE);

    expect(result.confirmations).toEqual([
      { pdfUrl: "https://example.com/new.pdf", confirmedByName: "Đối tác", confirmedAt: 1 },
    ]);
  });

  it("carries forward a pending link from a previous poll cycle (initialState)", () => {
    const initialState: PollState = { pendingPdfUrl: "https://example.com/waybill.pdf", pendingPdfMsgId: "0" };
    const messages = [msg({ msg_id: "1", content: "Đã in 3 đơn" })];
    const result = planFromMessages(messages, initialState);

    expect(result.confirmations).toHaveLength(1);
    expect(result.confirmations[0].pdfUrl).toBe("https://example.com/waybill.pdf");
  });

  it("handles two independent link+confirm cycles in one batch", () => {
    const messages = [
      msg({ msg_id: "1", content: "https://example.com/a.pdf" }),
      msg({ msg_id: "2", content: "Đã in 3 đơn" }),
      msg({ msg_id: "3", content: "https://example.com/b.pdf" }),
      msg({ msg_id: "4", content: "Đã in 3 đơn" }),
    ];
    const result = planFromMessages(messages, EMPTY_STATE);

    expect(result.confirmations.map((c) => c.pdfUrl)).toEqual(["https://example.com/a.pdf", "https://example.com/b.pdf"]);
    expect(result.state).toEqual(EMPTY_STATE);
  });

  it("returns lastMsgId from the final message even when nothing else happens", () => {
    const messages = [msg({ msg_id: "1", content: "chào buổi sáng" }), msg({ msg_id: "2", content: "trưa nay ăn gì" })];
    const result = planFromMessages(messages, EMPTY_STATE);

    expect(result.lastMsgId).toBe("2");
    expect(result.confirmations).toEqual([]);
  });

  // Same class of production bug as cancelReceiptPoller: a sticker/image/
  // system-notice message has non-string content (the bridge passes raw
  // Zalo payloads through uncoerced). Must skip it, not throw and abort
  // the whole cycle.
  it("skips a non-text message instead of crashing the whole batch", () => {
    const messages = [
      msg({ msg_id: "1", content: "https://example.com/waybill.pdf" }),
      { ...msg({ msg_id: "2" }), content: { href: "sticker.png" } } as unknown as ZaloMessage,
      msg({ msg_id: "3", content: "Đã in 3 đơn" }),
    ];
    const result = planFromMessages(messages, EMPTY_STATE);

    expect(result.confirmations).toEqual([
      { pdfUrl: "https://example.com/waybill.pdf", confirmedByName: "Đối tác", confirmedAt: 1 },
    ]);
    expect(result.lastMsgId).toBe("3");
  });

  describe("a confirmation sent as a reply to a message", () => {
    const reply = (msg_id: string, quotedId: string, quotedContent: string | null = null) =>
      msg({ msg_id, from_name: "Kho", content: "Đã in", quote: { msg_id: quotedId, content: quotedContent } });

    it("confirms the file of the message replied to, not the newest one, which stays pending", () => {
      const result = planFromMessages(
        [msg({ msg_id: "1", content: "https://example.com/morning.pdf" }), msg({ msg_id: "2", content: "https://example.com/noon.pdf" }), reply("3", "1")],
        EMPTY_STATE
      );

      expect(result.confirmations).toEqual([{ pdfUrl: "https://example.com/morning.pdf", confirmedByName: "Kho", confirmedAt: 1, quoted: true }]);
      expect(result.state).toEqual({ pendingPdfUrl: "https://example.com/noon.pdf", pendingPdfMsgId: "2" });
      expect(result.unresolved).toEqual([]);
    });

    it("finds a file sent before this batch in the history it is given", () => {
      const history = [msg({ msg_id: "old", content: "AWB: https://example.com/yesterday.pdf" })];
      const result = planFromMessages([reply("9", "old")], EMPTY_STATE, history);

      expect(result.confirmations.map((c) => c.pdfUrl)).toEqual(["https://example.com/yesterday.pdf"]);
      // The history is only looked into: its files are not new files.
      expect(result.pdfMessages).toEqual([]);
    });

    it("reads the link in the quoted text when the message itself is no longer held", () => {
      const quoted = "Đơn hàng mới\nAWB (Phiếu gửi hàng): https://example.com/awb.pdf\nPackage list: https://example.com/list.pdf";
      const result = planFromMessages([reply("9", "gone", quoted)], EMPTY_STATE);

      expect(result.confirmations.map((c) => c.pdfUrl)).toEqual(["https://example.com/awb.pdf"]);
    });

    it("clears the pending file when that is the one replied to", () => {
      const initialState: PollState = { pendingPdfUrl: "https://example.com/a.pdf", pendingPdfMsgId: "1" };
      const result = planFromMessages([reply("2", "1", "https://example.com/a.pdf")], initialState);

      expect(result.confirmations).toHaveLength(1);
      expect(result.state).toEqual(EMPTY_STATE);
    });

    it("confirms nothing, rather than guessing, when the message replied to holds no file", () => {
      const initialState: PollState = { pendingPdfUrl: "https://example.com/a.pdf", pendingPdfMsgId: "1" };
      const result = planFromMessages([reply("3", "2", "in giúp nhé")], initialState);

      expect(result.confirmations).toEqual([]);
      expect(result.unresolved).toEqual([{ msgId: "3", confirmedByName: "Kho" }]);
      expect(result.state).toEqual(initialState);
    });

    it("ignores a reply that does not say it was printed", () => {
      const result = planFromMessages(
        [msg({ msg_id: "1", content: "https://example.com/a.pdf" }), msg({ msg_id: "2", content: "ok", quote: { msg_id: "1", content: null } })],
        EMPTY_STATE
      );

      expect(result.confirmations).toEqual([]);
      expect(result.unresolved).toEqual([]);
    });
  });

  describe("pdfMessages (grouped Excel goes out when the PDF arrives, not on confirmation)", () => {
    it("reports a pdf link message even when nobody ever confirms it", () => {
      const messages = [
        msg({ msg_id: "1", ts: "1790000000000", content: "link: https://example.com/waybill.pdf" }),
        msg({ msg_id: "2", content: "chào buổi sáng" }),
      ];
      const result = planFromMessages(messages, EMPTY_STATE);

      expect(result.pdfMessages).toEqual([{ pdfUrl: "https://example.com/waybill.pdf", msgId: "1", ts: "1790000000000" }]);
      expect(result.confirmations).toEqual([]);
    });

    it("reports every pdf message of the batch, including one replaced before it was confirmed", () => {
      const messages = [
        msg({ msg_id: "1", content: "https://example.com/old.pdf" }),
        msg({ msg_id: "2", content: "https://example.com/new.pdf" }),
        msg({ msg_id: "3", content: "Đã in 3 đơn" }),
      ];
      const result = planFromMessages(messages, EMPTY_STATE);

      expect(result.pdfMessages.map((m) => [m.msgId, m.pdfUrl])).toEqual([
        ["1", "https://example.com/old.pdf"],
        ["2", "https://example.com/new.pdf"],
      ]);
    });

    it("does not report a pending link carried over from an earlier cycle again", () => {
      const initialState: PollState = { pendingPdfUrl: "https://example.com/waybill.pdf", pendingPdfMsgId: "0" };
      const result = planFromMessages([msg({ msg_id: "1", content: "Đã in 3 đơn" })], initialState);
      expect(result.pdfMessages).toEqual([]);
    });

    it("ignores non-text messages", () => {
      const messages = [{ ...msg({ msg_id: "1" }), content: { href: "https://example.com/x.pdf" } } as unknown as ZaloMessage];
      expect(planFromMessages(messages, EMPTY_STATE).pdfMessages).toEqual([]);
    });
  });
});
