// Doanh so nhan vien kenh Admin.
// Ban sao byte-identical o zalo-notify va wms-mcp: sua mot noi phai sua ca hai.

export type RevenueRow = {
  id: string;
  status?: number | string | null;
  sale_channel?: number | string | null;
  created_by_name?: string | null;
  private_description?: string | null;
  order_value?: number | string | null;
  products?: unknown;
  products2?: unknown;
};

export function normalizeRevenueName(value: unknown): string {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

export function selectRevenueEmployee(rows: RevenueRow[], nameArg: string): string[] {
  const names = [...new Set(rows.map((r) => String(r.created_by_name || "").trim()).filter(Boolean))];
  const exact = names.filter((n) => normalizeRevenueName(n) === normalizeRevenueName(nameArg));
  return exact.length
    ? exact
    : names.filter((n) => normalizeRevenueName(n).includes(normalizeRevenueName(nameArg)));
}

function rawProductsTotal(row: RevenueRow): number {
  const products = Array.isArray(row.products) && row.products.length ? row.products : row.products2;
  if (!Array.isArray(products)) return 0;
  return products.reduce((sum: number, pr: any) => {
    const totalAmount = pr?.totalAmount;
    const value = totalAmount !== null && totalAmount !== undefined
      ? Number(totalAmount)
      : (Number(pr?.price) || 0) * (Number(pr?.quantity) || 0) - (Number(pr?.discount) || 0);
    return sum + (Number.isFinite(value) ? value : 0);
  }, 0);
}

export function calculateRevenue(rows: RevenueRow[], employee: string): { total: number; orders: number; missingValueIds: string[] } {
  const seen = new Set<string>();
  const mine: RevenueRow[] = [];
  for (const row of rows) {
    const id = String(row.id || "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (String(row.created_by_name || "").trim() !== employee) continue;
    if (Number(row.sale_channel) !== 1) continue;
    if ([58, 63, 64].includes(Number(row.status))) continue;
    if (normalizeRevenueName(row.private_description).includes("copy tu don")) continue;
    mine.push(row);
  }
  let total = 0;
  const missingValueIds: string[] = [];
  for (const row of mine) {
    if (row.order_value !== null && row.order_value !== undefined) {
      total += Number(row.order_value) || 0;
    } else {
      missingValueIds.push(String(row.id));
      total += rawProductsTotal(row);
    }
  }
  return { total, orders: mine.length, missingValueIds };
}

const REVENUE_SELECT = "id,status,sale_channel,created_by_name,private_description,order_value";
const PAGE_SIZE = 500;

async function fetchRevenueAttempt(sb: any, startIso: string, endIso: string): Promise<{ rows: RevenueRow[]; expected: number }> {
  const build = (withCount: boolean) => {
    const query = withCount
      ? sb.from("orders").select(REVENUE_SELECT, { count: "exact" })
      : sb.from("orders").select(REVENUE_SELECT);
    return query
      .gte("created_at", startIso)
      .lt("created_at", endIso)
      .eq("sale_channel", 1)
      .not("status", "in", "(58,63,64)")
      .order("created_at", { ascending: true })
      .order("id", { ascending: true });
  };

  const first = await build(true).range(0, PAGE_SIZE - 1);
  if (first.error) throw first.error;
  const expected = Number(first.count ?? (first.data || []).length);
  const byId = new Map<string, RevenueRow>();
  for (const row of first.data || []) byId.set(String(row.id), row);

  for (let from = PAGE_SIZE; from < expected; from += PAGE_SIZE) {
    const page = await build(false).range(from, from + PAGE_SIZE - 1);
    if (page.error) throw page.error;
    for (const row of page.data || []) byId.set(String(row.id), row);
  }
  return { rows: [...byId.values()], expected };
}

/**
 * Chi lay don Admin chua huy trong ky, cot gon, sap xep on dinh.
 * Ban cu cua checkdoanhso keo toan bo don moi kenh kem raw products va
 * phan trang offset khong ORDER BY, nen co the mat/trung dong khi thang
 * co hang nghin don. Neu so dong duy nhat khong khop count exact thi
 * thu lai mot lan; van lech thi bao loi thay vi tra doanh so sai.
 */
export async function fetchRevenueRows(sb: any, startIso: string, endIso: string): Promise<RevenueRow[]> {
  let result = await fetchRevenueAttempt(sb, startIso, endIso);
  if (result.rows.length !== result.expected) {
    result = await fetchRevenueAttempt(sb, startIso, endIso);
  }
  if (result.rows.length !== result.expected) {
    throw new Error(`Không đọc đủ dữ liệu doanh số (${result.rows.length}/${result.expected} đơn)`);
  }

  const missing = result.rows.filter((r) => r.order_value === null || r.order_value === undefined);
  for (let i = 0; i < missing.length; i += 200) {
    const ids = missing.slice(i, i + 200).map((r) => r.id);
    const { data, error } = await sb
      .from("orders")
      .select("id,products:raw_data->products,products2:raw_data->data->products")
      .in("id", ids);
    if (error) throw error;
    const rawById = new Map((data || []).map((r: any) => [String(r.id), r]));
    for (const row of missing.slice(i, i + 200)) {
      const raw = rawById.get(String(row.id));
      if (raw) {
        row.products = raw.products;
        row.products2 = raw.products2;
      }
    }
  }
  return result.rows;
}
