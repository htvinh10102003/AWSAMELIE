// Nạp HẾT 1 bảng qua PostgREST: Supabase mặc định chỉ trả tối đa
// 1.000 dòng/lần gọi nên phải chia trang (range 1.000) cho đến khi đủ.
// Không chia trang thì bảng >1.000 dòng bị cắt âm thầm, không báo lỗi
// (2026-12-10: partial_return_orders đã 1.545 dòng, trang Đơn hoàn
// chưa nhận chỉ thấy 1.000 dòng đầu nên 570 đơn hoàn vẫn nằm trong mục
// chưa nhận dù đã có đơn 1 phần; return_receipt_checks 1.674 dòng
// cũng bị cắt tương tự).
export async function fetchAllRows(client, table, columns) {
  const STEP = 1000;
  let all = [];
  let from = 0;
  for (;;) {
    const { data, error } = await client.from(table).select(columns).range(from, from + STEP - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    all = all.concat(data);
    from += data.length;
    if (data.length < STEP) break;
  }
  return all;
}
