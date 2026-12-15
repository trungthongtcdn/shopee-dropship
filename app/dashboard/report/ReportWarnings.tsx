import { formatDateTimeVN } from "@/lib/format/datetime";
import { loadPriceSyncStatus, loadUnattachedPayments } from "@/lib/report/warnings";

const LISTED = 50;

// Two things that used to fail without anyone seeing: the price sheet no longer arriving, and
// money recorded for an order that lands on none of its lines.
export async function ReportWarnings() {
  const [price, unattached] = await Promise.all([loadPriceSyncStatus(), loadUnattachedPayments()]);

  return (
    <div className="toolbar" style={{ alignItems: "flex-start", flexDirection: "column" }}>
      {price.overdue ? (
        <span className="badge badge-danger">
          {price.receivedAt
            ? `Bảng giá không về từ ${formatDateTimeVN(price.receivedAt)}: kiểm tra script đồng bộ giá`
            : "Chưa nhận bảng giá lần nào: kiểm tra script đồng bộ giá"}
        </span>
      ) : (
        <span className="cell-muted">Bảng giá nhận lần cuối {formatDateTimeVN(price.receivedAt)}</span>
      )}
      {unattached.length > 0 ? (
        <details>
          <summary>
            <span className="badge badge-warning">{unattached.length} khoản tiền về chưa gắn được vào dòng đơn</span>
          </summary>
          <ul className="cell-muted">
            {unattached.slice(0, LISTED).map((payment) => (
              <li key={`${payment.shopeeOrderId}-${payment.sku}`}>
                <a href={`/dashboard/report?q=${encodeURIComponent(payment.shopeeOrderId)}`}>{payment.shopeeOrderId}</a> · SKU{" "}
                {payment.sku} · {payment.amount?.toLocaleString("vi-VN") ?? "-"}
              </li>
            ))}
          </ul>
          {unattached.length > LISTED ? <p className="cell-muted">Chỉ hiện {LISTED} khoản mới nhất.</p> : null}
        </details>
      ) : null}
    </div>
  );
}
