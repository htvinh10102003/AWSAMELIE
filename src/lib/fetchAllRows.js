// Nạp HẾT 1 bảng qua PostgREST: Supabase mặc định chỉ trả tối đa
// 1.000 dòng/lần gọi nên phải chia trang (range 1.000) cho đến khi đủ.
// Không chia trang thì bảng >1.000 dòng bị cắt âm thầm, không báo lỗi
// (2026-12-10: partial_return_orders đã 1.545 dòng, trang Đơn hoàn
// chưa nhận chỉ thấy 1.000 dòng đầu nên 570 đơn hoàn vẫn nằm trong mục
// chưa nhận dù đã có đơn 1 phần; return_receipt_checks 1.674 dòng
// cũng bị cắt tương tự).
//
// Vá 22/12/2026 (nhóm 4 rà soát phân trang): chia trang offset mà không
// ORDER BY thì Postgres không đảm bảo thứ tự giữa các trang — dòng có
// thể trùng/sót âm thầm (đúng lỗi doanh số bot 22/12: 206,7tr/178 đơn
// thay vì 273,4tr/253 đơn). Từ nay chỗ gọi BẮT BUỘC truyền khóa sắp xếp
// (options.orderBy: khóa chính, hoặc thời gian + khóa chính), helper tự
// gắn .order trước .range, đồng thời kiểm chứng bằng count exact +
// khử trùng theo khóa duy nhất (options.uniqueKey, mặc định là cột cuối
// của orderBy). Thiếu/trùng dòng hoặc tổng số dòng đổi giữa chừng (có
// ghi/xóa song song) thì thử lại 1 lần; vẫn lệch thì throw để chỗ gọi
// báo lỗi, thay vì trả số sai âm thầm.
//
// Chỗ gọi cần lọc (VD chỉ status 71/74) thì truyền options.applyFilters:
// (query) => query.in(...).not(...)... — được áp sau select, trước
// order/range ở MỌI trang, và count exact đếm đúng tập đã lọc.

function normalizeOrderBy(orderBy) {
  const list = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
  const normalized = list.map((item) => {
    if (typeof item === 'string' && item.trim()) {
      return { column: item.trim(), ascending: true };
    }
    if (item && typeof item.column === 'string' && item.column.trim()) {
      return { column: item.column.trim(), ascending: item.ascending !== false };
    }
    return null;
  });
  if (normalized.length === 0 || normalized.some((item) => item === null)) {
    throw new TypeError(
      'fetchAllRows: bắt buộc truyền options.orderBy (khóa chính, hoặc thời gian + khóa chính) để phân trang có thứ tự cố định.',
    );
  }
  return normalized;
}

// Khóa duy nhất phải nằm trong cột select thì mới khử trùng/kiểm đếm
// được. Bỏ qua kiểm tra khi select '*' hoặc có cú pháp lồng/alias phức
// tạp (dấu ngoặc) — khi đó dòng thiếu khóa sẽ bị bắt ở bước kiểm chứng.
function assertUniqueKeySelected(columns, uniqueKey) {
  if (typeof columns !== 'string') return;
  const trimmed = columns.trim();
  if (trimmed === '*' || trimmed.includes('(')) return;
  const selected = trimmed.split(',').map((part) => part.trim());
  const ok = selected.some((part) => part === uniqueKey || part.endsWith(`:${uniqueKey}`));
  if (!ok) {
    throw new TypeError(
      `fetchAllRows: cột khóa duy nhất "${uniqueKey}" phải có trong danh sách cột select để kiểm chứng trùng/thiếu dòng.`,
    );
  }
}

async function fetchAttempt(client, table, columns, orderBy, uniqueKey, pageSize, applyFilters) {
  const byKey = new Map();
  let expected = null;
  let rawCount = 0;
  let duplicateCount = 0;
  let missingKeyCount = 0;
  let from = 0;
  for (;;) {
    let query = client.from(table).select(columns, { count: 'exact' });
    if (applyFilters) query = applyFilters(query) || query;
    for (const { column, ascending } of orderBy) {
      query = query.order(column, { ascending });
    }
    const { data, error, count } = await query.range(from, from + pageSize - 1);
    if (error) throw error;
    if (count === null || count === undefined) {
      return { ok: false, reason: 'không nhận được count exact', expected, got: byKey.size };
    }
    if (expected === null) {
      expected = count;
    } else if (count !== expected) {
      return {
        ok: false,
        reason: `tổng số dòng đổi giữa chừng (${expected} -> ${count})`,
        expected,
        got: byKey.size,
      };
    }
    const rows = data || [];
    rawCount += rows.length;
    for (const row of rows) {
      const key = row ? row[uniqueKey] : null;
      if (key === null || key === undefined || key === '') {
        missingKeyCount += 1;
        continue;
      }
      const mapKey = String(key);
      if (byKey.has(mapKey)) duplicateCount += 1;
      else byKey.set(mapKey, row);
    }
    from += rows.length;
    if (rows.length === 0 || from >= expected) break;
  }
  if (missingKeyCount > 0) {
    return { ok: false, reason: `${missingKeyCount} dòng thiếu khóa "${uniqueKey}"`, expected, got: byKey.size };
  }
  if (duplicateCount > 0 || rawCount !== expected || byKey.size !== expected) {
    return {
      ok: false,
      reason: `trùng ${duplicateCount} dòng, nhận ${rawCount} dòng thô`,
      expected,
      got: byKey.size,
    };
  }
  return { ok: true, rows: [...byKey.values()], expected };
}

export async function fetchAllRows(client, table, columns, options = {}) {
  const orderBy = normalizeOrderBy(options.orderBy);
  const uniqueKey = options.uniqueKey || orderBy[orderBy.length - 1].column;
  assertUniqueKeySelected(columns, uniqueKey);
  const pageSize = options.pageSize === undefined ? 1000 : options.pageSize;
  if (!Number.isInteger(pageSize) || pageSize <= 0) {
    throw new TypeError('fetchAllRows: options.pageSize phải là số nguyên dương.');
  }
  const maxAttempts = options.maxAttempts === undefined ? 2 : options.maxAttempts;
  if (!Number.isInteger(maxAttempts) || maxAttempts <= 0) {
    throw new TypeError('fetchAllRows: options.maxAttempts phải là số nguyên dương.');
  }
  const applyFilters = options.applyFilters;
  if (applyFilters !== undefined && typeof applyFilters !== 'function') {
    throw new TypeError('fetchAllRows: options.applyFilters phải là hàm (query) => query.');
  }

  let lastFailure = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const result = await fetchAttempt(client, table, columns, orderBy, uniqueKey, pageSize, applyFilters);
    if (result.ok) return result.rows;
    lastFailure = result;
  }
  throw new Error(
    `Không nạp đủ bảng ${table}: nhận ${lastFailure.got}/${lastFailure.expected ?? '?'} dòng duy nhất ` +
      `sau ${maxAttempts} lần thử (${lastFailure.reason}). Không dùng số liệu thiếu/trùng này.`,
  );
}
