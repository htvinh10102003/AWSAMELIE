export type NhanhPrintType = "order" | "k80" | "label";

export function normalizePrintOrderIds(values: unknown[]): number[] {
  const seen = new Set<number>();
  const ids: number[] = [];
  for (const value of values || []) {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

export function chunkPrintOrderIds(ids: number[], size = 100): number[][] {
  const chunks: number[][] = [];
  for (let i = 0; i < ids.length; i += size) chunks.push(ids.slice(i, i + size));
  return chunks;
}

export function resolveNhanhPrintOptions(payload: any): {
  type: NhanhPrintType;
  paper: string;
  format: "pdf" | "html";
  error?: string;
} {
  const printSize = String(payload?.printSize || "").trim().toUpperCase();
  let type = String(payload?.type || "").trim().toLowerCase() as NhanhPrintType;
  if (!type) type = printSize === "K80" ? "k80" : "order";
  if (!["order", "k80", "label"].includes(type)) {
    return { type: "order", paper: "a5", format: "pdf", error: "Kiểu in chỉ nhận order, k80 hoặc label." };
  }
  let paper = String(payload?.paper || "").trim().toLowerCase();
  // Kho in bill thuc te o kho la A6. Nut cu ghi A4/A5 (printSize A4)
  // tung mac dinh paper a5, in len giay A6 scale 60% van tran trang phu;
  // map legacy A4 -> a6 de moi caller cu/bot deu ra dung 1 trang A6.
  if (!paper) paper = type === "k80" ? "k80" : type === "label" ? "105x60" : printSize === "A5" ? "a5" : "a6";
  const validPaper = type === "order"
    ? ["a5", "a6", "a7"].includes(paper)
    : type === "k80"
    ? paper === "k80"
    : /^\d{2,3}x\d{2,3}$/.test(paper) &&
      paper.split("x").every((n) => Number(n) >= 20 && Number(n) <= 300);
  if (!validPaper) {
    return { type, paper, format: "pdf", error: "Khổ giấy không thuộc kiểu in đã chọn." };
  }
  const format = String(payload?.format || "pdf").trim().toLowerCase();
  if (format !== "pdf" && format !== "html") {
    return { type, paper, format: "pdf", error: "Định dạng in chỉ nhận pdf hoặc html." };
  }
  return { type, paper, format };
}

export function invalidPrintOrderIds(response: any): number[] {
  if (response?.errorCode !== "ERR_DATA_404") return [];
  return normalizePrintOrderIds(Array.isArray(response?.data?.ids) ? response.data.ids : []);
}


export const PRINT_PACKING_STATUS = 42;
const PRINT_TRANSITION_FROM = new Set([54, 55, 56, 57]);

export function planPrintStatusTransition(status: unknown): "transition" | "already_packing" | "skip" {
  const value = Number(status);
  if (value === PRINT_PACKING_STATUS) return "already_packing";
  if (PRINT_TRANSITION_FROM.has(value)) return "transition";
  return "skip";
}

export interface PrintPageEntry {
  orderId: number;
  pageCount: number;
}

// Bill A6 theo mẫu doanh nghiệp có thể tràn sang trang phụ (nhiều SP/ghi
// chú dài) nên tổng số trang không nhất thiết bằng số đơn. Khi lệch,
// chia đôi lô và tải lại để xác định đúng số trang của từng đơn thay vì
// đoán trang i thuộc đơn i.
export function shouldSplitPrintChunk(pageCount: number, orderCount: number): boolean {
  return orderCount > 1 && pageCount !== orderCount;
}

export function splitPrintChunk(ids: number[]): [number[], number[]] {
  const mid = Math.ceil(ids.length / 2);
  return [ids.slice(0, mid), ids.slice(mid)];
}

export function buildPrintPageManifest(entries: PrintPageEntry[]) {
  const pages: Array<{ orderId: string; pageIndex: number; firstPage: boolean }> = [];
  const orderIds: string[] = [];
  for (const entry of entries || []) {
    const orderId = String(entry.orderId);
    const pageCount = Math.max(0, Math.floor(Number(entry.pageCount) || 0));
    if (!orderId || pageCount < 1) continue;
    orderIds.push(orderId);
    for (let i = 0; i < pageCount; i += 1) {
      pages.push({ orderId, pageIndex: pages.length, firstPage: i === 0 });
    }
  }
  return { pages, orderIds, totalPages: pages.length };
}
