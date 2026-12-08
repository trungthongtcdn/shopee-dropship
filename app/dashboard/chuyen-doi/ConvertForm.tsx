"use client";

import { useRef, useState } from "react";
import { shopFetch, shopRefusal } from "@/lib/shops/shopFetch";
import type { CombinationNote, ConvertTotals, KiotLine, SkippedRow } from "@/lib/convert/kiotConvert";

interface Converted {
  totals: ConvertTotals;
  lines: KiotLine[];
  skipped: SkippedRow[];
  combos: CombinationNote[];
  fileName: string;
  fileBase64: string;
}

const number = (value: number) => value.toLocaleString("vi-VN", { maximumFractionDigits: 2 });

const SKIP_REASONS: Record<SkippedRow["reason"], string> = {
  "no-code": "Thiếu Mã Kiot",
  "no-amount": "Chưa có Số tiền thanh toán",
  "no-quantity": "Thiếu SL (hoặc SL không lớn hơn 0)",
};

const COMBO_REASONS: Record<NonNullable<CombinationNote["reason"]>, string> = {
  "no-earlier-price": "Các dòng phía trên chưa có giá của thành phần nào",
  "several-unpriced": "Từ 2 thành phần trở lên chưa có giá ở các dòng phía trên",
  "remainder-not-positive": "Giá các thành phần đã có lớn hơn tổng tiền của dòng",
};

function download(fileName: string, base64: string) {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

export function ConvertForm() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Converted | null>(null);

  function setFile(file: File | null) {
    if (!file || !fileInputRef.current) return;
    const transfer = new DataTransfer();
    transfer.items.add(file);
    fileInputRef.current.files = transfer.files;
    setFileName(file.name);
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    data.set("round", data.get("round") === "on" ? "1" : "0");
    setBusy(true);
    setError(null);
    try {
      const response = await shopFetch("/api/convert/kiot", { method: "POST", body: data });
      // Not JSON when something in front of the route answers (proxy page, size limit).
      const json = await response.json().catch(() => null);
      if (!response.ok) {
        setResult(null);
        setError((await shopRefusal(response)) ?? json?.error ?? `Chuyển đổi thất bại (${response.status})`);
        return;
      }
      setResult(json as Converted);
    } catch {
      setResult(null);
      setError("Không gửi được file lên máy chủ.");
    } finally {
      setBusy(false);
    }
  }

  const totals = result?.totals;
  // The lines add up to the rows' total exactly; with prices rounded to the đồng they can differ
  // by a few đồng, which is shown as such and not as a mistake.
  const difference = totals ? totals.outputAmount - totals.inputAmount : 0;
  const matches = totals ? Math.abs(difference) < 0.5 : false;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
      <form onSubmit={handleSubmit} className="card" style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
        <label
          className={`drop-zone${dragActive ? " drag-active" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            setFile(e.dataTransfer.files?.[0] ?? null);
          }}
        >
          <input ref={fileInputRef} type="file" name="file" accept=".xlsx,.xls" required onChange={(e) => setFileName(e.target.files?.[0]?.name ?? null)} />
          <span>{fileName ?? "Kéo thả file báo cáo (đã xuất từ Báo cáo đối soát và chỉnh sửa) vào đây, hoặc bấm để chọn file"}</span>
          <span className="cell-sub">Cần có các cột Mã Kiot, SL, Số tiền thanh toán · .xlsx, .xls</span>
        </label>
        <div className="field" style={{ flexDirection: "row", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap" }}>
          <label className="field-label" htmlFor="customerCode">
            Mã khách hàng
          </label>
          <input id="customerCode" name="customerCode" type="text" placeholder="để trống nếu không cần" style={{ width: 220 }} />
          <label className="field-checkbox">
            <input type="checkbox" name="round" defaultChecked />
            Làm tròn đơn giá đến đồng
          </label>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Đang chuyển đổi…" : "Chuyển đổi"}
          </button>
          {error && <span className="editor-status">{error}</span>}
        </div>
      </form>

      {result && totals && (
        <>
          <div>
            <h3 style={{ marginTop: 0 }}>Đầu vào (báo cáo)</h3>
            <div className="stat-card-grid">
              <div className="stat-card">
                <div className="stat-card-value">{number(totals.inputRows)}</div>
                <div className="stat-card-label">dòng được chuyển đổi</div>
              </div>
              <div className="stat-card">
                <div className="stat-card-value">{number(totals.inputQuantity)}</div>
                <div className="stat-card-label">tổng SL</div>
              </div>
              <div className="stat-card">
                <div className="stat-card-value">{number(totals.inputAmount)}</div>
                <div className="stat-card-label">tổng Số tiền thanh toán</div>
              </div>
              <div className="stat-card">
                <div className="stat-card-value">{number(totals.skippedRows)}</div>
                <div className="stat-card-label">dòng bị bỏ ({number(totals.skippedAmount)} đ)</div>
              </div>
            </div>
          </div>

          <div>
            <h3 style={{ marginTop: 0 }}>
              Đầu ra (file Kiot){" "}
              <span className={`badge ${matches ? "badge-success" : "badge-warning"}`}>
                {matches ? "Tổng tiền khớp" : `Lệch ${number(difference)} đ do làm tròn đơn giá`}
              </span>
            </h3>
            <div className="stat-card-grid">
              <div className="stat-card">
                <div className="stat-card-value">{number(totals.outputLines)}</div>
                <div className="stat-card-label">dòng Mã hàng</div>
              </div>
              <div className="stat-card">
                <div className="stat-card-value">{number(totals.outputQuantity)}</div>
                <div className="stat-card-label">tổng Số lượng (sau khi tách)</div>
              </div>
              <div className="stat-card">
                <div className="stat-card-value">{number(totals.outputAmount)}</div>
                <div className="stat-card-label">tổng tiền (Đơn giá × Số lượng)</div>
              </div>
              <div className="stat-card">
                <div className="stat-card-value">{number(result.combos.filter((combo) => combo.split).length)}</div>
                <div className="stat-card-label">
                  combo đã tách · {number(result.combos.filter((combo) => !combo.split).length)} giữ nguyên
                </div>
              </div>
            </div>
            <button type="button" className="btn btn-success" onClick={() => download(result.fileName, result.fileBase64)}>
              Tải file Kiot ({result.fileName})
            </button>
          </div>

          {result.skipped.length > 0 && (
            <div>
              <h3 style={{ marginTop: 0 }}>Dòng bị bỏ khỏi file</h3>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Dòng</th>
                      <th>Mã Kiot</th>
                      <th>SL</th>
                      <th>Số tiền thanh toán</th>
                      <th>Lý do</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.skipped.map((row) => (
                      <tr key={row.rowNumber}>
                        <td className="num">{row.rowNumber}</td>
                        <td>{row.maKiot || "-"}</td>
                        <td className="num">{row.quantity ?? "-"}</td>
                        <td className="num">{row.amount === null ? "-" : number(row.amount)}</td>
                        <td>{SKIP_REASONS[row.reason]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {result.combos.length > 0 && (
            <div>
              <h3 style={{ marginTop: 0 }}>Combo</h3>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Dòng</th>
                      <th>Mã Kiot</th>
                      <th>Kết quả</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.combos.map((combo) => (
                      <tr key={combo.rowNumber}>
                        <td className="num">{combo.rowNumber}</td>
                        <td>{combo.code}</td>
                        <td>{combo.split ? <span className="badge badge-success">Đã tách</span> : <span className="badge badge-warning">Giữ nguyên · {combo.reason ? COMBO_REASONS[combo.reason] : ""}</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div>
            <h3 style={{ marginTop: 0 }}>Xem trước file Kiot</h3>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Mã hàng</th>
                    <th>Đơn giá</th>
                    <th>Số lượng</th>
                    <th>Thành tiền</th>
                  </tr>
                </thead>
                <tbody>
                  {result.lines.map((line) => (
                    <tr key={line.code}>
                      <td>{line.code}</td>
                      <td className="num">{number(line.unitPrice)}</td>
                      <td className="num">{number(line.quantity)}</td>
                      <td className="num">{number(line.unitPrice * line.quantity)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
