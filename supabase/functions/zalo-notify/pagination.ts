// Phan trang offset on dinh cho zalo-notify va wms-mcp.
// Ban sao byte-identical o hai noi: sua mot noi phai sua ca hai.
//
// Bai hoc doanh so 22/12/2026: phan trang offset khong ORDER BY co the
// sot/trung dong khi tap du lieu vuot 1.000 dong, tra so sai am tham.
// Helper nay bat buoc cho goi truyen khoa sap xep (khoa chinh, hoac
// thoi gian + khoa chinh), tu gan .order truoc .range, doi chieu
// count exact va khu trung theo khoa; thieu dong thi thu lai mot lan,
// van lech thi nem loi thay vi tra du lieu thieu cho bao cao.

export type FetchAllOrderKey = string | { column: string; ascending?: boolean };

export type FetchAllOptions = {
  pageSize?: number;
  // Keo cac trang sau trang dau song song (wms-mcp). Thu tu trang van
  // duoc giu nguyen khi ghep, khoa sap xep co dinh nen khong sot/trung.
  parallel?: boolean;
};

function normalizeOrderKeys(orderKeys: FetchAllOrderKey[]): { column: string; ascending: boolean }[] {
  if (!Array.isArray(orderKeys) || !orderKeys.length) {
    throw new Error("fetchAll: bắt buộc truyền khóa sắp xếp (khóa chính, hoặc thời gian + khóa chính)");
  }
  return orderKeys.map((key) => {
    const column = typeof key === "string" ? key : key?.column;
    if (!column || !/^[a-z_][a-z0-9_]*$/i.test(column)) {
      throw new Error(`fetchAll: khóa sắp xếp không hợp lệ: ${String(column)}`);
    }
    return { column, ascending: typeof key === "string" ? true : key.ascending !== false };
  });
}

async function fetchAllAttempt(
  sb: any,
  table: string,
  select: string,
  build: (q: any) => any,
  keys: { column: string; ascending: boolean }[],
  pageSize: number,
  parallel: boolean,
): Promise<{ rows: any[]; expected: number; complete: boolean }> {
  const page = (from: number, withCount: boolean) => {
    let query = build(
      withCount
        ? sb.from(table).select(select, { count: "exact" })
        : sb.from(table).select(select),
    );
    for (const key of keys) query = query.order(key.column, { ascending: key.ascending });
    return query.range(from, from + pageSize - 1);
  };

  const first = await page(0, true);
  if (first.error) throw first.error;
  const expected = Number(first.count ?? (first.data || []).length);
  const pages: any[][] = [first.data || []];

  const offsets: number[] = [];
  for (let from = pageSize; from < expected; from += pageSize) offsets.push(from);
  if (parallel) {
    const results = await Promise.all(offsets.map((from) => page(from, false)));
    for (const result of results) {
      if (result.error) throw result.error;
      pages.push(result.data || []);
    }
  } else {
    for (const from of offsets) {
      const result = await page(from, false);
      if (result.error) throw result.error;
      pages.push(result.data || []);
    }
  }

  // Khu trung theo toan bo khoa sap xep: khoa cuoi phai la khoa chinh
  // (duy nhat) va moi cot khoa phai co trong select, neu khong khong
  // doi chieu duoc tinh day du.
  const byKey = new Map<string, any>();
  let complete = true;
  for (const rows of pages) {
    for (const row of rows) {
      const values = keys.map((key) => row?.[key.column]);
      if (values.some((value) => value === null || value === undefined)) {
        complete = false;
        continue;
      }
      const dedupeKey = JSON.stringify(values.map(String));
      if (!byKey.has(dedupeKey)) byKey.set(dedupeKey, row);
    }
  }
  const rows = [...byKey.values()];
  return { rows, expected, complete: complete && rows.length === expected };
}

/**
 * Keo toan bo dong khop dieu kien trong `build` (chi loc, khong tu
 * .order/.range), sap xep co dinh theo `orderKeys` truoc khi phan trang.
 * So dong duy nhat khong khop count exact thi thu lai mot lan; van
 * lech thi nem loi de bao cao dung lai thay vi gui so sai.
 */
export async function fetchAll(
  sb: any,
  table: string,
  select: string,
  build: (q: any) => any,
  orderKeys: FetchAllOrderKey[],
  options: FetchAllOptions = {},
): Promise<any[]> {
  const keys = normalizeOrderKeys(orderKeys);
  const pageSize = Math.max(1, Math.min(1000, Number(options.pageSize) || 1000));
  const parallel = !!options.parallel;

  let result = await fetchAllAttempt(sb, table, select, build, keys, pageSize, parallel);
  if (!result.complete) {
    result = await fetchAllAttempt(sb, table, select, build, keys, pageSize, parallel);
  }
  if (!result.complete) {
    throw new Error(
      `Không đọc đủ dữ liệu ${table} (${result.rows.length}/${result.expected} dòng), dừng để không báo số sai`,
    );
  }
  return result.rows;
}
