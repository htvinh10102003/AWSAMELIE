// Kéo dữ liệu đầu vào cho wms-allocation theo hướng tối ưu nhanh:
// - Chỉ 2 config cần thiết.
// - Chỉ inventory có thể khớp với dòng sản phẩm của đơn đang phân bổ,
//   nhưng vẫn giữ fallback product_id -> product_code -> product_name
//   đã chuẩn hóa và alias trùng ghi đè như khi kéo toàn bộ tồn kho.
// - Chỉ deleted_orders / orders_printabledate của order ID đang xét.
// - Các chunk/trang độc lập kéo song song có giới hạn; mọi vòng kéo vẫn
//   qua fetchAllPaged (order khóa chính + count exact + dedupe + retry).

import { cleanStr } from "./allocation.ts";
import { fetchAllPaged } from "./pagination.ts";

export const ALLOCATION_CONFIG_KEYS = [
  "print_allowed_statuses",
  "print_priority_mode",
];

export const INVENTORY_SELECT = "product_id, product_code, product_name, on_hand";

// Cột đơn cho response full (caller cũ: báo cáo cũ, Mobile, Check hàng
// giục về, bot/MCP, nhanh-order-actions). Chỉ giữ cột các caller thật sự
// đọc; raw_data vẫn giữ vì báo cáo cũ lọc khách theo raw_data và popup
// chi tiết dùng làm nguồn ban đầu trước khi tải lại đơn.
export const FULL_ORDER_SELECT = [
  "id",
  "depot_id",
  "created_by_name",
  "created_at",
  "description",
  "private_description",
  "status",
  "handover_ids",
  "sale_channel",
  "traffic_source",
  "carrier_name",
  "raw_data",
  "carrier_code",
  "carrier_date",
  "packed_at",
  "printed_at",
  "ecom_order_id",
  "customer_name",
  "order_products!order_id(product_id, product_code, product_name, quantity)",
].join(", ");

// Cột đơn cho mode compact (trang Đơn hàng đặc biệt): chỉ đủ để phân bổ,
// dựng filter options và lọc tồn/miss mã vận đơn. Đơn hiển thị trên bảng
// đặc biệt được trang tự tải riêng theo trang.
export const COMPACT_ORDER_SELECT = [
  "id",
  "created_at",
  "status",
  "carrier_name",
  "carrier_code",
  "sale_channel",
  "created_by_name",
  "depot_id",
  "printed_at",
  "order_products!order_id(product_id, product_code, product_name, quantity)",
].join(", ");

export function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

export async function mapConcurrent<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  const limit = Math.max(1, Math.min(32, concurrency || 1));
  for (let i = 0; i < items.length; i += limit) {
    const batch = items.slice(i, i + limit);
    const batchResults = await Promise.all(batch.map((item, j) => fn(item, i + j)));
    batchResults.forEach((result, j) => {
      results[i + j] = result;
    });
  }
  return results;
}

export async function fetchConfigMap(supabase: any): Promise<Record<string, string>> {
  const rows = await fetchAllPaged(supabase, {
    table: "system_configs",
    select: "key, value",
    key: "key",
    label: "cấu hình hệ thống",
    applyFilters: (q: any) => q.in("key", ALLOCATION_CONFIG_KEYS),
  });
  const configMap: Record<string, string> = {};
  rows.forEach((row: any) => {
    configMap[row.key] = row.value;
  });
  return configMap;
}

export async function fetchInventoryTotal(supabase: any): Promise<number> {
  const { count, error } = await supabase
    .from("product_inventories")
    .select("product_id", { count: "exact", head: true });
  if (error) throw error;
  if (count === null || count === undefined) {
    throw new Error("Không đọc được tổng số sản phẩm tồn kho — dừng phân bổ để tránh trả số sai");
  }
  return Number(count);
}

// Kéo các dòng theo danh sách ID (deleted_orders / orders_printabledate)
// theo chunk song song. Mỗi chunk vẫn qua fetchAllPaged nên count exact,
// dedupe và retry khi đọc thiếu được giữ nguyên.
export async function fetchRowsByIds(
  supabase: any,
  opts: {
    table: string;
    select: string;
    key: string;
    label: string;
    ids: string[];
    chunkSize?: number;
    concurrency?: number;
  },
): Promise<any[]> {
  const uniqueIds = [...new Set(opts.ids.map(String).filter(Boolean))];
  if (uniqueIds.length === 0) return [];
  const chunks = chunkArray(uniqueIds, opts.chunkSize ?? 200);
  const chunkRows = await mapConcurrent(chunks, opts.concurrency ?? 4, (chunk) =>
    fetchAllPaged(supabase, {
      table: opts.table,
      select: opts.select,
      key: opts.key,
      label: opts.label,
      applyFilters: (q: any) => q.in(opts.key, chunk),
    })
  );
  const byKey = new Map<string, any>();
  chunkRows.flat().forEach((row) => byKey.set(String(row[opts.key]), row));
  return [...byKey.values()];
}

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Pattern khớp một khóa đã chuẩn hóa (cleanStr): không phân biệt hoa
// thường, cho phép khoảng trắng/-/_ (và NBSP) ở bất kỳ vị trí nào, đúng
// với phép so cleanStr(a) === cleanStr(b) của logic cũ.
export function normalizedKeyPattern(normalizedKey: string): string {
  const separator = "[\\s\\-_\\u00a0]*";
  return separator +
    Array.from(normalizedKey).map(escapeRegExp).join(separator) +
    separator;
}

// Pattern khớp product_id sau trim: cho phép khoảng trắng ở hai đầu,
// giữ phân biệt hoa thường như map id_ của logic cũ.
export function trimmedIdPattern(trimmedId: string): string {
  return "[\\s\\u00a0]*" + escapeRegExp(trimmedId) + "[\\s\\u00a0]*";
}

async function fetchInventoryByPatterns(
  supabase: any,
  column: string,
  patterns: string[],
  operator: "match" | "imatch",
  chunkSize: number,
): Promise<any[]> {
  if (patterns.length === 0) return [];
  const chunks = chunkArray(patterns, chunkSize);
  const chunkRows = await mapConcurrent(chunks, 8, (chunk) => {
    const pattern = chunk.length === 1 ? `^${chunk[0]}$` : `^(${chunk.join("|")})$`;
    return fetchAllPaged(supabase, {
      table: "product_inventories",
      select: INVENTORY_SELECT,
      key: "product_id",
      label: "tồn kho",
      applyFilters: (q: any) => q.filter(column, operator, pattern),
    });
  });
  return chunkRows.flat();
}

const inventoryCollator = new Intl.Collator("en-US");

// Chỉ kéo inventory có thể được chọn cho ít nhất một dòng sản phẩm:
// 1. Mọi dòng khớp product_id đã trim (kể cả biến thể khoảng trắng).
// 2. Dòng chưa khớp id mới cần xét product_code chuẩn hóa; kéo mọi dòng
//    có cùng alias code để alias trùng ghi đè đúng như kéo toàn bộ.
// 3. Dòng chưa khớp cả id lẫn code mới cần xét product_name chuẩn hóa.
// Candidate được sắp lại theo product_id (collation en-US của DB) để thứ
// tự ghi đè alias trùng giữ nguyên.
export async function fetchInventoryCandidates(
  supabase: any,
  orders: any[],
): Promise<any[]> {
  const lines = orders.flatMap((order) =>
    Array.isArray(order.order_products) ? order.order_products : []
  );
  if (lines.length === 0) return [];

  const candidates = new Map<string, any>();
  const candidateTrimmedIds = new Set<string>();
  const candidateCodeKeys = new Set<string>();
  const addRows = (rows: any[]) => {
    rows.forEach((row) => {
      candidates.set(String(row.product_id), row);
      candidateTrimmedIds.add(String(row.product_id).trim());
      const codeKey = cleanStr(row.product_code);
      if (codeKey) candidateCodeKeys.add(codeKey);
    });
  };

  const trimmedIds = [
    ...new Set(
      lines
        .map((line: any) => String(line.product_id).trim())
        .filter((id: string) => id && id !== "undefined"),
    ),
  ];
  addRows(
    await fetchInventoryByPatterns(
      supabase,
      "product_id",
      trimmedIds.map(trimmedIdPattern),
      "match",
      100,
    ),
  );

  const idResolved = (line: any): boolean => {
    const trimmedId = String(line.product_id).trim();
    return Boolean(trimmedId && trimmedId !== "undefined" && candidateTrimmedIds.has(trimmedId));
  };

  const codeKeys = [
    ...new Set(
      lines
        .filter((line: any) => !idResolved(line))
        .map((line: any) => cleanStr(line.product_code))
        .filter(Boolean),
    ),
  ];
  addRows(
    await fetchInventoryByPatterns(
      supabase,
      "product_code",
      codeKeys.map(normalizedKeyPattern),
      "imatch",
      20,
    ),
  );

  const codeResolved = (line: any): boolean => {
    const key = cleanStr(line.product_code);
    return Boolean(key && candidateCodeKeys.has(key));
  };

  const nameKeys = [
    ...new Set(
      lines
        .filter((line: any) => !idResolved(line) && !codeResolved(line))
        .map((line: any) => cleanStr(line.product_name))
        .filter(Boolean),
    ),
  ];
  addRows(
    await fetchInventoryByPatterns(
      supabase,
      "product_name",
      nameKeys.map(normalizedKeyPattern),
      "imatch",
      10,
    ),
  );

  return [...candidates.values()].sort((a, b) => {
    const byCollation = inventoryCollator.compare(
      String(a.product_id),
      String(b.product_id),
    );
    if (byCollation !== 0) return byCollation;
    return String(a.product_id) < String(b.product_id)
      ? -1
      : String(a.product_id) > String(b.product_id)
      ? 1
      : 0;
  });
}
