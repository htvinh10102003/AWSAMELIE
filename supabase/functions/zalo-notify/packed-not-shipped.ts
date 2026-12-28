// Bao cao don da dong goi nhung chua di (Vinh duyet 24/12/2026).
// - 08:35: packed_at <= 12:00 hom truoc (gio Viet Nam, gom dung moc).
// - 13:35: packed_at <= 00:00 hom nay (gio Viet Nam, gom dung moc).
// Khong gioi han moc duoi: don con ket tiep tuc xuat hien o cac luot sau.
// Loai Tu Van Chuyen; status 40/43 tach rieng; co BBBG van bao.
// Chat chi tong/trang thai/DVVC, khong liet ke don (Vinh chot 28/12/2026);
// danh sach chi tiet van luu snapshot de Owner xuat Excel.

import { addDays, formatVnDateKey } from "./bbbg-report.ts";

export const PACKED_NOT_SHIPPED_STATUSES = [40, 43] as const;

export const PACKED_NOT_SHIPPED_STATUS_NAMES: Record<number, string> = {
  40: "Đã đóng gói",
  43: "Chờ thu gom",
};

export type PackedNotShippedCohort = "morning" | "afternoon";

export function packedNotShippedCutoff(today: string, cohort: PackedNotShippedCohort): string {
  return cohort === "morning"
    ? `${addDays(today, -1)}T12:00:00+07:00`
    : `${today}T00:00:00+07:00`;
}

export function packedNotShippedCutoffLabel(today: string, cohort: PackedNotShippedCohort): string {
  return cohort === "morning"
    ? `Đơn đóng từ 12:00 ${formatVnDateKey(addDays(today, -1))} trở về trước`
    : `Đơn đóng từ 00:00 ${formatVnDateKey(today)} trở về trước`;
}

function compactText(value: unknown): string {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

export function isSelfTransport(row: any): boolean {
  return compactText(row?.carrier_name).includes("tuvanchuyen");
}

export function selectPackedNotShipped(
  rows: any[],
  today: string,
  cohort: PackedNotShippedCohort,
): any[] {
  const cutoffMs = Date.parse(packedNotShippedCutoff(today, cohort));
  const seen = new Set<string>();
  return (rows || [])
    .filter((row) => {
      const id = String(row?.id || "");
      if (!id || seen.has(id)) return false;
      if (!PACKED_NOT_SHIPPED_STATUSES.includes(Number(row?.status) as any)) return false;
      const packedMs = Date.parse(String(row?.packed_at || ""));
      if (!Number.isFinite(packedMs) || packedMs > cutoffMs) return false;
      if (isSelfTransport(row)) return false;
      seen.add(id);
      return true;
    })
    .sort((a, b) =>
      String(a.packed_at || "").localeCompare(String(b.packed_at || ""))
      || String(a.id || "").localeCompare(String(b.id || "")));
}

export function packedNotShippedStatusBreakdown(rows: any[]): { status: number; label: string; count: number }[] {
  return PACKED_NOT_SHIPPED_STATUSES.map((status) => ({
    status,
    label: PACKED_NOT_SHIPPED_STATUS_NAMES[status],
    count: (rows || []).filter((row) => Number(row?.status) === status).length,
  }));
}

export function packedNotShippedCarrierLabel(raw: unknown): string {
  const name = String(raw || "").trim();
  if (!name) return "Chưa có ĐVVC";
  const compact = compactText(name);
  if (compact.includes("spx")) return "SPX";
  if (compact.includes("jt") || compact.includes("jnt")) return "J&T";
  if (compact.includes("giaohangnhanh") || compact === "ghn") return "GHN";
  if (compact.includes("viettel")) return "Viettel Post";
  return name;
}

export function packedNotShippedCarrierBreakdown(rows: any[]): { label: string; count: number }[] {
  const byCarrier = new Map<string, number>();
  for (const row of rows || []) {
    const label = packedNotShippedCarrierLabel(row?.carrier_name);
    byCarrier.set(label, (byCarrier.get(label) || 0) + 1);
  }
  return [...byCarrier.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "vi"))
    .map(([label, count]) => ({ label, count }));
}

const PACKED_NOT_SHIPPED_LIST_VARS = [
  "{danh_sach_dong_chua_di_sang}",
  "{danh_sach_dong_chua_di_chieu}",
] as const;

// Migrate template da luu DB-BOT tu ban con danh sach don. Go ca dong
// "Danh sach:" ngay truoc bien; template tuy chinh chua bien o giua dong
// thi chi go bien/nhan danh sach, giu cac bien tong hop con lai.
export function stripPackedNotShippedListFromTemplate(template: unknown): string {
  const out: string[] = [];
  for (const rawLine of String(template || "").split("\n")) {
    let line = rawLine;
    const hasListVar = PACKED_NOT_SHIPPED_LIST_VARS.some((v) => line.includes(v));
    if (hasListVar) {
      for (const v of PACKED_NOT_SHIPPED_LIST_VARS) line = line.split(v).join("");
      line = line.replace(/Danh sách(?: đơn)?\s*:\s*/gi, "").trimEnd();
      if (!line.trim()) {
        if (/^Danh sách(?: đơn)?\s*:?$/i.test(String(out[out.length - 1] || "").trim())) out.pop();
        continue;
      }
    }
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd();
}
