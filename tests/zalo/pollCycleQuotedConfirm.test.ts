import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { prisma } from "@/lib/db";
import { makePdf } from "../waybill/pdfFixture";

const fetchMessages = vi.fn();
const sendFile = vi.fn();
const sendGroupMessage = vi.fn();
vi.mock("@/lib/zalo/bridge", () => ({
  fetchMessages: (...args: unknown[]) => fetchMessages(...args),
  sendFile: (...args: unknown[]) => sendFile(...args),
  sendGroupMessage: (...args: unknown[]) => sendGroupMessage(...args),
}));

// Each link is one order, named after the file: .../morning.pdf holds SP-morning.
const parseWaybillPdf = vi.fn();
vi.mock("@/lib/zalo/parseWaybill", () => ({
  downloadWaybillPdf: async (url: string) => Object.assign(await makePdf(1), { url }),
  parseWaybillPdf: (...args: unknown[]) => parseWaybillPdf(...args),
}));

import { runPollCycle, WAYBILL_CONFIRM_PURPOSE } from "@/lib/zalo/poller";

const parsedFor = (pdf: { url: string }) => {
  const name = pdf.url.split("/").pop()!.replace(".pdf", "");
  const shopeeOrderId = `SP-${name}`;
  return {
    orders: [{ shopeeOrderId, trackingCode: null }],
    pages: [{ pageIndex: 0, shopeeOrderId, trackingCode: null, declaredTotalQuantity: 1, items: [{ name: "Ghế", variant: "Đen", quantity: 1 }] }],
    labelCount: 1,
  };
};

const message = (msg_id: string, content: string, quote?: { msg_id: string; content: string | null }) => ({
  msg_id,
  from_uid: "u",
  from_name: "Kho",
  is_self: false,
  content,
  ts: String(Date.now()),
  ...(quote ? { quote } : {}),
});

async function clear() {
  await prisma.waybillFile.deleteMany();
  await prisma.waybillDraft.deleteMany();
  await prisma.zaloConfirmationLog.deleteMany();
  await prisma.zaloWatchConfig.deleteMany();
  await prisma.order.deleteMany();
}

describe("runPollCycle with a reply", () => {
  beforeEach(async () => {
    await clear();
    for (const mock of [fetchMessages, sendFile, sendGroupMessage, parseWaybillPdf]) mock.mockReset();
    sendFile.mockResolvedValue(undefined);
    sendGroupMessage.mockResolvedValue(undefined);
    parseWaybillPdf.mockImplementation(async (pdf: { url: string }) => parsedFor(pdf));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await prisma.zaloWatchConfig.create({ data: { purpose: WAYBILL_CONFIRM_PURPOSE, threadId: "GQ", threadType: "group", threadName: "Kho", lastProcessedMsgId: "q2" } });
  });

  afterEach(() => vi.restoreAllMocks());

  it("looks the replied-to message up in what the bridge still holds, and records that file", async () => {
    const held = [message("q1", "https://cdn.example/morning.pdf"), message("q2", "https://cdn.example/noon.pdf")];
    // With a cursor the bridge returns only what is new; without one, everything it holds.
    fetchMessages.mockImplementation(async (_thread: string, _type: string, since?: string | null) =>
      since ? [message("q3", "Đã in", { msg_id: "q1", content: null })] : [...held, message("q3", "Đã in", { msg_id: "q1", content: null })]
    );

    const result = await runPollCycle();

    expect(result).toEqual({ processed: 1, confirmed: 1 });
    const logs = await prisma.zaloConfirmationLog.findMany();
    expect(logs.map((log) => log.pdfUrl)).toEqual(["https://cdn.example/morning.pdf"]);
    expect(logs[0].orderIds).toEqual(["SP-morning"]);
  });

  it("does not record a file twice when a second person replies to it later", async () => {
    const first = new Date("2026-01-01T02:00:00.000Z");
    await prisma.order.create({ data: { shopeeOrderId: "SP-morning", categoryName: "A", status: "x", sendStatus: "sent", sentAt: first, rawRowHash: "h", sheetRowIndex: 1 } });
    await prisma.zaloConfirmationLog.create({ data: { threadId: "GQ", pdfUrl: "https://cdn.example/morning.pdf", orderIds: ["SP-morning"], matchedCount: 1 } });
    fetchMessages.mockResolvedValue([message("q9", "đã in rồi nhé", { msg_id: "gone", content: "https://cdn.example/morning.pdf" })]);

    const result = await runPollCycle();

    expect(result).toEqual({ processed: 1, confirmed: 0 });
    expect(await prisma.zaloConfirmationLog.count()).toBe(1);
    expect((await prisma.order.findFirstOrThrow({ where: { shopeeOrderId: "SP-morning" } })).sentAt).toEqual(first);
  });

  it("says in the group that it could not tell which file, once", async () => {
    fetchMessages.mockResolvedValue([message("q-unknown", "Đã in", { msg_id: "gone", content: "in giúp nhé" })]);

    await runPollCycle();
    await runPollCycle();

    expect(await prisma.zaloConfirmationLog.count()).toBe(0);
    expect(sendGroupMessage).toHaveBeenCalledTimes(1);
    expect(sendGroupMessage.mock.calls[0][0]).toBe("GQ");
    expect(String(sendGroupMessage.mock.calls[0][1])).toContain("không xác định được file");
    expect(String(sendGroupMessage.mock.calls[0][1])).toContain("Kho");
  });

  afterAll(async () => {
    await clear();
    await prisma.$disconnect();
  });
});
