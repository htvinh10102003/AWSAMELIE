// Chuan hoa SQL do AI sinh truoc khi chay ai_readonly_sql.
// Loi that 21/12/2026 14:07: AI viet "o.sale_channel ILIKE '%Shopee%'"
// trong khi sale_channel la integer -> Postgres bao
// "operator does not exist: integer ~~* unknown" va bot tra loi loi tho.
// Lop nay sua cac mau sai kieu pho bien mot cach xac dinh, khong can AI:
// - sale_channel ILIKE ten kenh -> so sanh bang ma so kenh.
// - cot so (integer/numeric) dung LIKE/ILIKE/~~/~~* -> ep ::text.
// Ban sao o wms-mcp/sql-guard.ts phai giong het byte (test kiem tra).

const CHANNEL_CODES: Record<string, number> = {
  admin: 1,
  lazada: 41,
  shopee: 42,
  tiktok: 48,
  "tik tok": 48,
};

// Cot so trong cac bang AI duoc tra (orders/order_products/
// product_inventories/order_histories/packing_logs/ecom_return_orders).
const NUMERIC_COLUMNS = [
  "sale_channel",
  "depot_id",
  "status",
  "is_declared_fee",
  "status_old",
  "status_new",
  "step",
  "platform_id",
  "business_id",
  "return_type",
  "nhanh_status_id",
  "quantity",
  "price",
  "order_value",
  "cod_amount",
  "order_total",
  "remain",
  "shipping",
  "available",
  "on_hand",
  "amount",
];

export function sanitizeAiSql(sql: string): string {
  let out = String(sql || "");

  // sale_channel ILIKE '%Shopee%' -> sale_channel = 42 (NOT ILIKE -> <>).
  out = out.replace(
    /((?:[A-Za-z_][\w]*\.)?sale_channel)\s+(not\s+)?i?like\s+'([^']*)'/gi,
    (whole, col: string, not: string | undefined, pattern: string) => {
      const name = pattern.replace(/[%_]/g, "").trim().toLowerCase();
      const code = CHANNEL_CODES[name];
      if (code === undefined) return whole;
      return not ? `${col} <> ${code}` : `${col} = ${code}`;
    },
  );

  // Cot so con lai dung LIKE/ILIKE/~~/~~* -> ep ::text truoc toan tu.
  const cols = NUMERIC_COLUMNS.join("|");
  const re = new RegExp(
    `((?:[A-Za-z_][\\w]*\\.)?(?:${cols}))(\\s+(?:not\\s+)?(?:i?like|~~\\*|~~)\\s+)`,
    "gi",
  );
  out = out.replace(re, "$1::text$2");

  return out;
}
