// Bao cao don truot BBBG (22/12/2026).
// Cohort theo ngay in, cua so 7 ngay lich gan nhat (gom hom nay).
// Lan dau chay chi lay don in tu hom truoc tro di de khong dao backlog cu.
// So da bao luu o bot_kv DB-BOT qua getSecret/setSecret cua index.ts va
// chi duoc ghi sau khi gui Zalo thanh cong.

export const BBBG_SHIPPED_STATUSES = [43, 59, 60, 61, 71, 72, 74] as const;

export const BBBG_STATUS_NAMES: Record<number, string> = {
  43: "Chờ thu gom",
  59: "Đang chuyển",
  60: "Thành công",
  61: "Thất bại",
  71: "Đang chuyển hoàn",
  72: "Đã chuyển hoàn",
  74: "Xác nhận hoàn",
};

export type BbbgLedgerEntry = {
  at: string;
  status: number;
  printedDate: string;
};

export type BbbgLedger = {
  version: 1;
  startDate: string;
  reported: Record<string, BbbgLedgerEntry>;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function addDays(dateKey: string, days: number): string {
  const [y, m, d] = String(dateKey).split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

export function vnDateKeyFromIso(value: unknown): string {
  const ms = Date.parse(String(value || ""));
  if (!Number.isFinite(ms)) return "";
  const dt = new Date(ms + 7 * 3600 * 1000);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

export function formatVnDateKey(dateKey: string): string {
  const [y, m, d] = String(dateKey || "").split("-");
  return y && m && d ? `${d}/${m}/${y}` : String(dateKey || "");
}

function hasHandoverValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.some((x) => String(x ?? "").trim() !== "");
  if (value === null || value === undefined) return false;
  return String(value).trim() !== "" && String(value).trim() !== "[]";
}

export function hasBbbg(row: any): boolean {
  if (hasHandoverValue(row?.handover_ids)) return true;
  const raw = row?.raw_data;
  return hasHandoverValue(raw?.info?.handoverIds)
    || hasHandoverValue(raw?.data?.info?.handoverIds)
    || hasHandoverValue(raw?.handoverIds);
}

export function sanitizeBbbgLedger(raw: unknown, today: string): BbbgLedger {
  let parsed: any = raw;
  if (typeof raw === "string") {
    try { parsed = JSON.parse(raw || "{}"); } catch { parsed = {}; }
  }
  const startDate = DATE_RE.test(String(parsed?.startDate || ""))
    ? String(parsed.startDate)
    : addDays(today, -1);
  const reported: Record<string, BbbgLedgerEntry> = {};
  if (parsed?.reported && typeof parsed.reported === "object" && !Array.isArray(parsed.reported)) {
    for (const [id, entry] of Object.entries<any>(parsed.reported)) {
      if (!id || !entry || typeof entry !== "object") continue;
      reported[String(id)] = {
        at: String(entry.at || ""),
        status: Number(entry.status) || 0,
        printedDate: DATE_RE.test(String(entry.printedDate || "")) ? String(entry.printedDate) : "",
      };
    }
  }
  return { version: 1, startDate, reported };
}

export function bbbgWindow(today: string, ledger: BbbgLedger): { from: string; to: string } {
  const sevenDayFrom = addDays(today, -6);
  return {
    from: ledger.startDate > sevenDayFrom ? ledger.startDate : sevenDayFrom,
    to: today,
  };
}

export function selectBbbgCandidates(rows: any[], ledger: BbbgLedger, today: string): any[] {
  const { from, to } = bbbgWindow(today, ledger);
  const seen = new Set<string>();
  return (rows || [])
    .filter((row) => {
      const id = String(row?.id || "");
      if (!id || seen.has(id)) return false;
      const printedDate = vnDateKeyFromIso(row?.printed_at);
      if (!printedDate || printedDate < from || printedDate > to) return false;
      if (!BBBG_SHIPPED_STATUSES.includes(Number(row?.status) as any)) return false;
      if (hasBbbg(row)) return false;
      if (ledger.reported[id]) return false;
      seen.add(id);
      return true;
    })
    .sort((a, b) => String(a.printed_at || "").localeCompare(String(b.printed_at || ""))
      || String(a.id).localeCompare(String(b.id)));
}

export function bbbgBreakdown(rows: any[]): { status: number; label: string; count: number }[] {
  const counts = new Map<number, number>();
  for (const row of rows || []) {
    const status = Number(row?.status);
    counts.set(status, (counts.get(status) || 0) + 1);
  }
  return BBBG_SHIPPED_STATUSES
    .filter((status) => counts.has(status))
    .map((status) => ({ status, label: BBBG_STATUS_NAMES[status], count: counts.get(status) || 0 }));
}

function channelLabel(channel: unknown): string {
  const n = Number(channel);
  if (n === 42) return "Shopee";
  if (n === 48) return "TikTok";
  if (n === 41) return "Lazada";
  if (n === 1) return "Admin";
  return `Kênh ${channel ?? "?"}`;
}

function carrierLabel(raw: unknown): string {
  const name = String(raw || "").trim();
  if (!name) return "Chưa có ĐVVC";
  const compact = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (compact.includes("spx")) return "SPX";
  if (compact.includes("jt") || compact.includes("jnt")) return "J&T";
  if (compact.includes("giaohangnhanh") || compact === "ghn") return "GHN";
  if (compact.includes("viettel")) return "Viettel Post";
  return name;
}

export function bbbgOrderLine(row: any): string {
  const displayId = [42, 48].includes(Number(row?.sale_channel)) && row?.ecom_order_id
    ? String(row.ecom_order_id)
    : String(row?.id || "");
  const parts = [
    displayId,
    row?.carrier_code ? String(row.carrier_code) : "chưa có mã vận đơn",
    channelLabel(row?.sale_channel),
    carrierLabel(row?.carrier_name),
    BBBG_STATUS_NAMES[Number(row?.status)] || `Trạng thái ${row?.status}`,
    `in ${formatVnDateKey(vnDateKeyFromIso(row?.printed_at)).slice(0, 5)}`,
  ];
  // Giu ca ID Nhanh khi ma hien thi la ma san, de kho tra cuu/doi chieu.
  if (displayId !== String(row?.id || "")) parts.splice(1, 0, `ID ${row.id}`);
  return `- ${parts.join(" | ")}`;
}

export function markBbbgReported(
  ledger: BbbgLedger,
  candidates: any[],
  reportedAtIso: string,
  today: string,
): BbbgLedger {
  const next: BbbgLedger = {
    version: 1,
    startDate: ledger.startDate,
    reported: { ...ledger.reported },
  };
  for (const row of candidates || []) {
    const id = String(row?.id || "");
    if (!id || next.reported[id]) continue;
    next.reported[id] = {
      at: reportedAtIso,
      status: Number(row?.status) || 0,
      printedDate: vnDateKeyFromIso(row?.printed_at),
    };
  }
  // Don in ngoai cua so 7 ngay khong con kha nang vao bao cao nua.
  // Giu 30 ngay de truy vet, tranh bot_kv phinh vo han.
  const pruneBefore = addDays(today, -30);
  for (const [id, entry] of Object.entries(next.reported)) {
    const reportedDate = vnDateKeyFromIso(entry.at);
    if (reportedDate && reportedDate < pruneBefore) delete next.reported[id];
  }
  return next;
}

export function shouldMarkBbbgReport(template: unknown): boolean {
  return String(template || "").includes("{danh_sach_truot_bbbg}");
}
