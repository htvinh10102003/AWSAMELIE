// Helper thuan cho hang doi in don (khong JSX) — de test offline bang node.
// 1 dong print_requests (snake_case) duoc map sang dang modal dang dung
// (camelCase) truoc khi dua vao cac ham nay, tru created_at giu nguyen.

const DONE_KEY = "done_print_request_id";

// Xep cu nhat truoc theo created_at tang dan (don nao tao truoc in truoc).
// created_at thieu thi coi nhu rat cu (ve dau) — don that luon co created_at.
export function sortQueueOldestFirst(rows) {
  return [...(rows || [])].sort(
    (a, b) =>
      new Date(a.created_at || 0).getTime() -
      new Date(b.created_at || 0).getTime(),
  );
}

// Doc tap id file da in xong tu localStorage (du phong khi cap nhat DB
// loi). Dinh dang moi la mang JSON; doc duoc ca chuoi don cu neu co.
export function readDonePrintRequestIds() {
  try {
    const raw = localStorage.getItem(DONE_KEY);
    if (!raw) return new Set();
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return new Set(parsed.map(String));
    } catch {
      /* Khong phai JSON -> coi ca chuoi la 1 id cu */
    }
    return new Set([String(raw)]);
  } catch {
    return new Set();
  }
}

// Ghi them 1 id vao tap da in xong (localStorage).
export function markPrintRequestDoneLocal(id) {
  try {
    const ids = readDonePrintRequestIds();
    ids.add(String(id));
    localStorage.setItem(DONE_KEY, JSON.stringify([...ids]));
  } catch {
    /* Bo qua loi ghi localStorage */
  }
}

// Bot Telegram gửi lại 1 file đã in (đổi status DB về 'pending'):
// gỡ ID đó khỏi danh sách đã-in local, không thì popup vẫn ẩn file
// này dù DB đã cho in lại. Gọi khi load lại hàng đợi, trước khi lọc.
export function dropStaleDoneIds(rows) {
  try {
    const ids = readDonePrintRequestIds();
    if (ids.size === 0) return;
    const pendingIds = new Set(
      (rows || [])
        .filter((r) => r && r.status === "pending")
        .map((r) => String(r.id)),
    );
    let changed = false;
    for (const id of [...ids]) {
      if (pendingIds.has(id)) {
        ids.delete(id);
        changed = true;
      }
    }
    if (changed) localStorage.setItem(DONE_KEY, JSON.stringify([...ids]));
  } catch {
    /* Không crash giao diện vì localStorage */
  }
}

// Loc hang doi dang cho: chi giu status 'pending', bo file da in xong
// (localStorage), xep cu nhat truoc.
export function filterPendingQueue(rows, doneIds) {
  const done = doneIds instanceof Set ? doneIds : new Set();
  return sortQueueOldestFirst(
    (rows || []).filter(
      (r) => r && r.status === "pending" && !done.has(String(r.id)),
    ),
  );
}

// So file CON CHO sau file dang hien (an note khi bang 0).
export function remainingQueueCount(queue) {
  return Math.max(0, (queue || []).length - 1);
}

// Link trang in của Nhanh cho đúng các đơn truyền vào (mẫu từ
// OrderReport.openNhanhPrint): 1 đơn thì dạng pickup đầy đủ, nhiều
// đơn thì dạng rút gọn; khổ K80 thêm &typePrint=k80, khổ A4/A5 thì
// không. Trả "" khi thiếu businessId hoặc không có mã đơn.
export function buildNhanhPrintUrl(businessId, orderIds, printSize) {
  const biz = String(businessId || "").trim();
  const ids = (Array.isArray(orderIds) ? orderIds : [])
    .map((x) => String(x ?? "").trim())
    .filter(Boolean);
  if (!biz || ids.length === 0) return "";
  const idString = ids.join(",");
  const k80 = printSize === "K80" ? "&typePrint=k80" : "";
  if (ids.length === 1) {
    return `https://pos.nhanh.vn/order/manage/pickup?storeId=${biz}&businessId=${biz}&ids=${idString}&emptyLayout=true&printDialogMode=manual&format=print${k80}`;
  }
  return `https://pos.nhanh.vn/order/manage/pickup?ids=${idString}&storeId=${biz}&format=print&printDialogMode=manual&noclose=1${k80}`;
}

// Link in het han chua (expires_at qua gio hien tai).
export function isPrintRowExpired(row, nowMs = Date.now()) {
  if (!row?.expires_at) return false;
  return nowMs > new Date(row.expires_at).getTime();
}

// Map 1 dong print_requests (snake_case, tu Supabase) sang dang modal
// dang dung (camelCase) + co expired.
export function toPrintRequestView(row) {
  return {
    ...row,
    targetEmail: row.target_email,
    orderIds: row.order_ids || [],
    printUrl: row.print_url,
    printUrls: row.print_urls || [],
    shopeeCount: row.shopee_count ?? 0,
    tiktokCount: row.tiktok_count ?? 0,
    channel: row.channel || "both",
    createdBy: row.created_by,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    expired: isPrintRowExpired(row),
  };
}
