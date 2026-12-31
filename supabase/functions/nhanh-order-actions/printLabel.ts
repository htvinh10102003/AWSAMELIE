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
  if (!paper) paper = type === "k80" ? "k80" : type === "label" ? "105x60" : "a5";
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
