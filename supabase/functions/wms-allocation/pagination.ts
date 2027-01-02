// Phân trang ổn định cho wms-allocation (vá 22/12/2026, nhóm 2 của rà
// soát phân trang không sắp xếp — cùng mẫu lỗi doanh số T12: kéo offset
// 1.000 không ORDER BY nên sót/trùng dòng khi bảng vượt 1.000 dòng).
//
// Mọi vòng kéo dữ liệu của hàm phân bổ đi qua fetchAllPaged:
// - .order theo khóa chính thật của bảng (đã xác minh schema live
//   22/12/2026: product_inventories.product_id, orders.id,
//   deleted_orders.order_id, orders_printabledate.order_id,
//   system_configs.key — đều PK text NOT NULL) nên thứ tự trang cố định.
// - Trang đầu lấy count exact; khử trùng theo khóa chính.
// - Số dòng duy nhất không khớp count exact (thiếu/trùng do dữ liệu đổi
//   giữa các trang) thì kéo lại toàn bộ một lần; vẫn lệch thì throw để
//   hàm trả lỗi rõ ràng thay vì phân bổ tồn kho trên dữ liệu thiếu.

export type FetchAllPagedOptions = {
  table: string;
  select: string;
  // Khóa chính của bảng: vừa là cột sắp xếp, vừa là khóa khử trùng.
  key: string;
  // Tên hiển thị trong thông báo lỗi, vd "tồn kho", "đơn hàng".
  label: string;
  pageSize?: number;
  // Số trang kéo song song sau trang đầu (trang đầu phải xong trước để
  // biết count exact). Mặc định 8 để không mở quá nhiều request cùng lúc.
  concurrency?: number;
  // Lọc thêm (vd .in('status', ...)); áp cho mọi trang kể cả trang đếm.
  applyFilters?: (query: any) => any;
};

async function fetchAllPagedAttempt(
  sb: any,
  opts: FetchAllPagedOptions,
): Promise<{ rows: any[]; expected: number | null }> {
  const pageSize = opts.pageSize ?? 1000;
  const build = (withCount: boolean) => {
    let query = withCount
      ? sb.from(opts.table).select(opts.select, { count: "exact" })
      : sb.from(opts.table).select(opts.select);
    if (opts.applyFilters) query = opts.applyFilters(query);
    return query.order(opts.key, { ascending: true });
  };

  const first = await build(true).range(0, pageSize - 1);
  if (first.error) throw first.error;
  const expected = first.count === null || first.count === undefined
    ? null
    : Number(first.count);
  const byKey = new Map<string, any>();
  for (const row of first.data || []) byKey.set(String(row[opts.key]), row);

  // expected null (không lấy được count exact) thì không kiểm chứng
  // được độ đủ — coi như lệch để vòng ngoài thử lại rồi báo lỗi.
  const total = expected ?? byKey.size;
  const offsets: number[] = [];
  for (let from = pageSize; from < total; from += pageSize) offsets.push(from);
  const concurrency = Math.max(1, Math.min(32, opts.concurrency ?? 8));
  // Kéo các trang còn lại song song theo lô, nhưng vẫn gộp theo đúng thứ
  // tự offset để thứ tự dòng cuối cùng không đổi so với kéo tuần tự.
  for (let i = 0; i < offsets.length; i += concurrency) {
    const batch = offsets.slice(i, i + concurrency);
    const pages = await Promise.all(
      batch.map((from) => build(false).range(from, from + pageSize - 1)),
    );
    for (const page of pages) {
      if (page.error) throw page.error;
      for (const row of page.data || []) byKey.set(String(row[opts.key]), row);
    }
  }
  return { rows: [...byKey.values()], expected };
}

export async function fetchAllPaged(sb: any, opts: FetchAllPagedOptions): Promise<any[]> {
  let result = await fetchAllPagedAttempt(sb, opts);
  if (result.expected === null || result.rows.length !== result.expected) {
    result = await fetchAllPagedAttempt(sb, opts);
  }
  if (result.expected === null || result.rows.length !== result.expected) {
    throw new Error(
      `Không đọc đủ dữ liệu ${opts.label} (${result.rows.length}/${result.expected ?? "?"} dòng) — dừng phân bổ để tránh chia đơn trên dữ liệu thiếu`,
    );
  }
  return result.rows;
}
