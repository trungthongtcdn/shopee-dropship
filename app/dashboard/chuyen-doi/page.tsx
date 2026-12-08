import { ConvertForm } from "./ConvertForm";

export const dynamic = "force-dynamic";

export default function ChuyenDoiPage() {
  return (
    <main className="page">
      <h1>Chuyển đổi báo cáo</h1>
      <p className="cell-muted">
        Xuất file Excel ở tab Báo cáo đối soát, kiểm tra và sửa nếu cần, rồi chọn file đó ở đây để chuyển sang file nhập hàng của Kiot. Combo
        (ví dụ HopMuc12A+TrongMuc12A*2) được tách khi các dòng phía trên đã có giá của một thành phần; các dòng cùng Mã hàng được gộp lại.
      </p>
      <ConvertForm />
    </main>
  );
}
