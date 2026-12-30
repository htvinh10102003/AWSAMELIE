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

// Overlay vị trí kệ: cấu hình chung system_configs
// print_location_overlay_config, tọa độ pt từ góc trên-trái trang mẫu.
export const LOCATION_OVERLAY_CONFIG_KEY = "print_location_overlay_config";
export const DEFAULT_LOCATION_OVERLAY_CONFIG: Record<string, { x: number; yTop: number; width: number; fontSize: number }> = {
  bill: { x: 8, yTop: 190, width: 230, fontSize: 8.5 },
  shopee: { x: 8, yTop: 218, width: 156, fontSize: 8 },
  tiktok: { x: 8, yTop: 218, width: 156, fontSize: 8 },
  lazada: { x: 8, yTop: 218, width: 156, fontSize: 8 },
};
const LOCATION_OVERLAY_REFERENCE: Record<string, { width: number; height: number }> = {
  bill: { width: 297, height: 420 },
  shopee: { width: 283, height: 425 },
  tiktok: { width: 283, height: 425 },
  lazada: { width: 283, height: 425 },
};

const clampOverlay = (value: unknown, min: number, max: number, fallback: number) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

export function normalizeLocationOverlayConfig(raw: any) {
  let parsed = raw;
  if (typeof raw === "string") {
    try { parsed = JSON.parse(raw); } catch { parsed = null; }
  }
  const out: Record<string, { x: number; yTop: number; width: number; fontSize: number }> = {};
  for (const surface of Object.keys(DEFAULT_LOCATION_OVERLAY_CONFIG)) {
    const fallback = DEFAULT_LOCATION_OVERLAY_CONFIG[surface];
    const cfg = parsed?.[surface] || {};
    out[surface] = {
      x: clampOverlay(cfg.x, 0, 500, fallback.x),
      yTop: clampOverlay(cfg.yTop ?? cfg.y, 0, 700, fallback.yTop),
      width: clampOverlay(cfg.width ?? cfg.boxWidth, 90, 340, fallback.width),
      fontSize: clampOverlay(cfg.fontSize, 7, 14, fallback.fontSize),
    };
  }
  return out;
}

export function formatLocationOverlayLine(line: any): string {
  if (typeof line === "string") return line;
  const name = String(line?.name || line?.product_name || line?.product_code || "Sản phẩm").trim();
  const qty = Number(line?.quantity ?? line?.qty) || 1;
  const location = String(line?.location || line?.location_code || "").trim();
  return `${name} x${qty} · ${location || "Chưa có vị trí"}`;
}

export function resolveLocationOverlayLayout(args: {
  config?: any;
  surface?: string;
  pageWidth: number;
  pageHeight: number;
  lines?: any[];
  measure?: (text: string, fontSize: number) => number;
}) {
  const surface = LOCATION_OVERLAY_REFERENCE[args.surface || ""] ? String(args.surface) : "bill";
  const cfg = normalizeLocationOverlayConfig(args.config)[surface];
  const ref = LOCATION_OVERLAY_REFERENCE[surface];
  const scaleX = args.pageWidth / ref.width;
  const scaleY = args.pageHeight / ref.height;
  const fontSize = clampOverlay(cfg.fontSize * Math.min(scaleX, scaleY), 7, 14, cfg.fontSize);
  const padding = 4;
  const lineHeight = fontSize * 1.22;
  const x = clampOverlay(cfg.x * scaleX, 4, Math.max(4, args.pageWidth - 96), 4);
  const width = clampOverlay(cfg.width * scaleX, 90, Math.max(90, args.pageWidth - x - 6), 156);
  const usable = Math.max(40, width - padding * 2);
  const measure = args.measure || ((text: string, size: number) => text.length * size * 0.52);
  const wrapped: string[] = [];
  const wrapText = (text: string) => {
    const out: string[] = [];
    let cur = "";
    for (const word of text.split(/\s+/).filter(Boolean)) {
      const next = cur ? `${cur} ${word}` : word;
      if (measure(next, fontSize) <= usable || !cur) cur = next;
      else { out.push(cur); cur = word; }
    }
    if (cur) out.push(cur);
    return out;
  };
  for (const rawLine of args.lines || []) {
    const text = formatLocationOverlayLine(rawLine);
    const splitAt = text.lastIndexOf(" · ");
    if (splitAt < 0) {
      wrapped.push(...wrapText(text));
      continue;
    }
    const headLines = wrapText(text.slice(0, splitAt));
    const tail = text.slice(splitAt + 3);
    const last = headLines[headLines.length - 1] || "";
    if (last && measure(`${last} · ${tail}`, fontSize) <= usable) {
      headLines[headLines.length - 1] = `${last} · ${tail}`;
      wrapped.push(...headLines);
    } else {
      wrapped.push(...headLines, `· ${tail}`);
    }
  }
  let shown = wrapped;
  if (shown.length > 10) {
    const hidden = shown.length - 9;
    shown = [...shown.slice(0, 9), `… (+${hidden} dòng)`];
  }
  const boxHeight = Math.ceil(shown.length * lineHeight + padding * 2);
  let yTop = clampOverlay(cfg.yTop * scaleY, 4, Math.max(4, args.pageHeight - boxHeight - 4), 4);
  if (yTop + boxHeight > args.pageHeight - 4) yTop = Math.max(4, args.pageHeight - boxHeight - 4);
  return { x, yTop, width, fontSize, padding, lineHeight, boxHeight, lines: shown };
}
