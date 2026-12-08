import { NextRequest, NextResponse } from "next/server";
import { withShop } from "@/lib/shops/guard";
import { convertToKiot } from "@/lib/convert/kiotConvert";
import { buildKiotWorkbook, readReportRows } from "@/lib/convert/kiotFile";
import { vnDateText } from "@/lib/format/vnTime";

// "Chuyển đổi báo cáo": the report exported from "Báo cáo đối soát" and checked by hand comes
// in, the Kiot import file goes out together with what is needed to check it (see
// lib/convert/kiotConvert.ts for the rules). Nothing is stored.
async function handlePOST(request: NextRequest) {
  const formData = await request.formData();
  const file = formData.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "Chưa chọn file." }, { status: 400 });

  let report;
  try {
    report = readReportRows(Buffer.from(await file.arrayBuffer()));
  } catch {
    return NextResponse.json({ error: "Không đọc được file Excel này." }, { status: 400 });
  }
  if (report.missingColumns.length > 0) {
    return NextResponse.json(
      { error: `File thiếu cột: ${report.missingColumns.join(", ")}.`, missingColumns: report.missingColumns },
      { status: 400 }
    );
  }

  const customerCode = String(formData.get("customerCode") ?? "");
  const result = convertToKiot(report.rows, { roundToDong: formData.get("round") !== "0" });
  const workbook = buildKiotWorkbook(result.lines, customerCode);

  return NextResponse.json({
    totals: result.totals,
    lines: result.lines,
    skipped: result.skipped,
    combos: result.combos,
    fileName: `kiot-import-${vnDateText(new Date())}.xlsx`,
    fileBase64: workbook.toString("base64"),
  });
}

export const POST = withShop(handlePOST, { check: "header" });
