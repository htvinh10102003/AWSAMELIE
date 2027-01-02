// Hàm thuần cho lọc in đơn theo ĐVVC + ngày tạo — KHÔNG import gì,
// để kiểm thử offline bằng node và để edge nhanh-order-actions dùng.
// (File nằm cùng thư mục function nên deploy kèm index.ts.)

export const CARRIER_ALIASES: Record<string, string[]> = {
  // Mã người dùng gõ -> các mảnh tên hãng trong dữ liệu (carrier_name).
  // Dữ liệu thật (12/2026): "SPX Express", "Giaohangnhanh",
  // "JT Express", "Tự Vận Chuyển". Gõ mã ngắn (SPX, GHN, JT) là đủ.
  SPX: ["SPX"],
  GHN: ["Giaohangnhanh"],
  JT: ["JT Express"],
  "J&T": ["JT Express"],
  GHTK: ["Giaohangtietkiem", "GHTK"],
  VTP: ["Viettel"],
  BEST: ["Best Express"],
  NINJA: ["Ninja"],
};

function norm(s: string): string {
  return String(s || "").toLowerCase().replace(/\s+/g, "");
}

// Mã ĐVVC người dùng gõ có khớp tên hãng trong dữ liệu không?
// Khớp khi tên hãng (bỏ khoảng trắng, không phân biệt hoa thường)
// chứa 1 trong các mảnh của mã đó (theo bảng alias, hoặc chính mã gõ).
export function matchCarrierName(typedCode: string, carrierName: string): boolean {
  const typed = String(typedCode || "").trim().toUpperCase();
  const stored = norm(carrierName);
  if (!typed || !stored) return false;
  const fragments = CARRIER_ALIASES[typed] || [typed];
  return fragments.some((f) => stored.includes(norm(f)));
}

// Ngày ISO yyyy-mm-dd (ngày VN người dùng gõ) -> mốc cuối ngày đó
// theo giờ VN (23:59:59.999+07 = 16:59:59.999Z), dạng ms epoch UTC
// để so với created_at trong DB (lưu UTC). Trả null khi ngày sai.
export function untilDateCutoffMs(isoDate: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || "").trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return Date.UTC(y, mo - 1, d, 16, 59, 59, 999);
}

// Đơn tạo đến hết ngày đó không? created_at sai/thiếu thì giữ lại
// (không loại đơn chỉ vì không đọc được ngày tạo).
export function isCreatedBy(order: any, cutoffMs: number | null): boolean {
  if (cutoffMs === null) return true;
  const t = new Date(order?.created_at || 0).getTime();
  return Number.isNaN(t) || t <= cutoffMs;
}

// Gom số đơn theo tên ĐVVC (để bot liệt kê khi lọc hãng không khớp
// đơn nào). Tên trống -> "(chưa có ĐVVC)". Tối đa 10 hãng, nhiều trước.
export function groupCarrierCounts(
  orders: any[],
): Array<{ name: string; count: number }> {
  const map = new Map<string, number>();
  for (const o of orders || []) {
    const name = String(o?.carrier_name || "").trim() || "(chưa có ĐVVC)";
    map.set(name, (map.get(name) || 0) + 1);
  }
  return [...map.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);
}

// Ghi chú đơn có trống không? Cả ghi chú thường (description) và ghi
// chú riêng (private_description) đều phải trống; thẻ HTML, &nbsp;
// và khoảng trắng không tính là ghi chú.
export function isBlankOrderNote(order: any): boolean {
  const clean = (value: unknown) =>
    String(value ?? "")
      .replace(/<[^>]*>/g, " ")
      .replace(/&nbsp;|&#160;/gi, " ")
      .trim();
  return clean(order?.description) === "" && clean(order?.private_description) === "";
}

// Ứng viên in lịch Admin SPX không ghi chú: đúng kênh Admin (1),
// trạng thái Đơn mới (54), ĐVVC SPX, không ghi chú, chưa in.
// Điều kiện "đủ hàng" do caller kiểm tra bằng nhóm printable của
// wms-allocation trước khi đưa vào đây.
export function isAdminSpxNoNoteCandidate(order: any): boolean {
  return String(order?.sale_channel) === "1"
    && String(order?.status) === "54"
    && matchCarrierName("SPX", order?.carrier_name)
    && isBlankOrderNote(order)
    && !order?.printed_at;
}

// Chọn đơn Admin SPX không ghi chú từ nhóm đủ hàng: lọc đúng điều
// kiện, loại đơn đang nằm trong yêu cầu in chờ, khử trùng theo id,
// xếp cũ trước rồi mới cắt giới hạn (limit null = tất cả).
export function selectAdminSpxNoNoteOrders(
  printable: any[],
  pendingPrintOrderIds: Set<string> = new Set(),
  limit: number | null = null,
): any[] {
  const seen = new Set<string>();
  const eligible = (printable || []).filter((order: any) => {
    const id = String(order?.id ?? "");
    if (!id || seen.has(id) || pendingPrintOrderIds.has(id)) return false;
    if (!isAdminSpxNoNoteCandidate(order)) return false;
    seen.add(id);
    return true;
  });
  eligible.sort((a: any, b: any) => {
    const byDate = new Date(a?.created_at || 0).getTime()
      - new Date(b?.created_at || 0).getTime();
    return byDate !== 0 ? byDate : Number(a?.id || 0) - Number(b?.id || 0);
  });
  return limit !== null ? eligible.slice(0, limit) : eligible;
}

// Xếp đơn in: Shopee (kênh 42) trước, TikTok (kênh 48) sau; trong mỗi
// sàn đơn cũ trước. Nhãn gộp trong 1 file PDF cũng theo thứ tự này
// nên lúc in không lẫn sàn, đỡ nhầm đơn vị vận chuyển. Kênh lạ (nếu
// có) xếp cuối.
export function sortPrintOrders(orders: any[]): any[] {
  const channelRank = (o: any) => {
    const ch = String(o?.sale_channel);
    if (ch === "42") return 0;
    if (ch === "48") return 1;
    return 2;
  };
  return [...(orders || [])].sort((a: any, b: any) => {
    const r = channelRank(a) - channelRank(b);
    if (r !== 0) return r;
    return (
      new Date(a?.created_at || 0).getTime() -
      new Date(b?.created_at || 0).getTime()
    );
  });
}
