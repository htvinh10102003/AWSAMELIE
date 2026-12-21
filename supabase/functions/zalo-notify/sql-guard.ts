// Chuan hoa SQL do AI sinh truoc khi chay ai_readonly_sql.
// Loi that 21/12/2026 14:07: AI viet "o.sale_channel ILIKE '%Shopee%'"
// trong khi sale_channel la integer -> Postgres bao
// "operator does not exist: integer ~~* unknown" va bot tra loi loi tho.
// Lop nay sua cac mau sai kieu pho bien mot cach xac dinh, khong can AI:
// - sale_channel ILIKE ten kenh -> so sanh bang ma so kenh.
// - cot so (integer/numeric) dung LIKE/ILIKE/~~/~~* -> ep ::text.
// Loi that 21/12/2026 14:13: AI viet "o.id = 900000183" trong khi
// orders.id la TEXT -> "operator does not exist: text = integer".
// - cot ma dang text so sanh voi so nguyen tran -> boc nhay don.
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

// Cot ma dang text: AI hay viet so tran (id Nhanh toan chu so).
const TEXT_CODE_COLUMNS = [
  "id",
  "order_id",
  "product_id",
  "ecom_order_id",
  "carrier_code",
  "product_code",
  "return_id",
  "original_ecom_order_id",
  "customer_phone",
  "location_code",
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

  // Che chuoi literal de cac phep sua duoi khong cham vao noi dung chuoi.
  const literals: string[] = [];
  out = out.replace(/'(?:[^']|'')*'/g, (lit) => {
    literals.push(lit);
    return `'\u0001${literals.length - 1}\u0001'`;
  });

  // Cot ma text = so tran -> boc nhay: o.id = 900000183 -> o.id = '900000183'.
  // Bo ca ep kieu so di kem (900000183::int) vi ep xong lai thanh integer.
  const textCols = TEXT_CODE_COLUMNS.join("|");
  const colRef = `(?<![\\w])((?:[A-Za-z_][\\w]*\\.)?(?:${textCols})(?:\\s*::\\s*text)?)`;
  out = out.replace(
    new RegExp(`${colRef}(\\s*(?:=|<>|!=|>=|<=|>|<)\\s*)(-?\\d+)(?:\\s*::\\s*(?:int|integer|bigint|numeric))?(?![\\w.])`, "gi"),
    "$1$2'$3'",
  );
  // Dang dao nguoc: 900000183 = o.id
  out = out.replace(
    new RegExp(`(?<![\\w.'])(-?\\d+)(?:\\s*::\\s*(?:int|integer|bigint|numeric))?(\\s*(?:=|<>|!=|>=|<=|>|<)\\s*)${colRef}(?![\\w])`, "gi"),
    "'$1'$2$3",
  );
  // IN (so, so, ...) tren cot ma text -> boc nhay tung so.
  out = out.replace(
    new RegExp(`${colRef}(\\s+(?:not\\s+)?in\\s*\\()([\\d\\s,\\-]+)(\\))`, "gi"),
    (_w, col: string, head: string, list: string, tail: string) =>
      col + head + list.replace(/-?\d+/g, (n) => `'${n}'`) + tail,
  );

  // Cot so con lai dung LIKE/ILIKE/~~/~~* -> ep ::text truoc toan tu.
  const cols = NUMERIC_COLUMNS.join("|");
  const re = new RegExp(
    `((?:[A-Za-z_][\\w]*\\.)?(?:${cols}))(\\s+(?:not\\s+)?(?:i?like|~~\\*|~~)\\s+)`,
    "gi",
  );
  out = out.replace(re, "$1::text$2");

  out = out.replace(/'\u0001(\d+)\u0001'/g, (_w, i: string) => literals[Number(i)]);
  return out;
}
