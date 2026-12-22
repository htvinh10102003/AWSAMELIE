import { normalizeHeader, parseCsv } from "./stock-sheet.ts";

export type SizeBreakAlert = {
  n: string;
  q: number;
  stock: number;
};

export type StockSheetConfig = {
  name?: unknown;
  url?: unknown;
  description?: unknown;
};

export const DEFAULT_STOCK_SHEET = {
  name: "Data theo dõi hàng",
  url: "https://docs.google.com/spreadsheets/d/1qbCQQHRuxOCMYCH1mDbyfCTo9WmJpkeSpyIaMNFZBD0/edit#gid=0",
  description: "Theo dõi hàng đặt/đã giao/còn lại theo mã sản phẩm",
};

const KNOWN_STOCK_SHEET_ID = "1qbCQQHRuxOCMYCH1mDbyfCTo9WmJpkeSpyIaMNFZBD0";

/**
 * Exact variant identity (model + colour + size), tolerant only of case,
 * Vietnamese diacritics, spacing and punctuation around separators.
 */
export function normalizeVariantName(value: unknown): string {
  return normalizeHeader(value);
}

function parseRemaining(value: string): number {
  const raw = String(value ?? "").trim().replace(/\s+/g, "");
  if (!raw) return 0;

  let normalized = raw;
  if (/^[+-]?\d{1,3}(\.\d{3})+(,\d+)?$/.test(raw)) {
    normalized = raw.replace(/\./g, "").replace(",", ".");
  } else if (/^[+-]?\d+(,\d+)?$/.test(raw)) {
    normalized = raw.replace(",", ".");
  } else if (!/^[+-]?\d+(\.\d+)?$/.test(raw)) {
    throw new Error(`Số lượng còn lại không đọc được: ${value}`);
  }

  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Số lượng còn lại không đọc được: ${value}`);
  }
  return parsed;
}

function findHeader(headers: string[], aliases: string[], pattern: RegExp): number {
  const normalized = headers.map(normalizeHeader);
  for (const alias of aliases) {
    const idx = normalized.indexOf(normalizeHeader(alias));
    if (idx >= 0) return idx;
  }
  return normalized.findIndex((header) => pattern.test(header));
}

/**
 * Return normalized variant names that are still waiting for stock.
 * A variant can have several PO rows: any row with remaining > 0 means the
 * variant is excluded, even if another PO row is zero/negative.
 */
export function pendingVariantNames(csv: string): Set<string> {
  const table = parseCsv(csv);
  if (!table.length) throw new Error("File theo dõi hàng trống");

  // Prefer a real header row (it may sit below a title/blank rows). Use the
  // Số lượng còn lại column directly when present. The live Data tab header
  // is Mã | Số lượng đơn | (sub-header) | Tổng số lượng đã giao | Ngày | PO |
  // Dự kiến trả hàng, with no remaining column, so remaining is then
  // ordered - delivered per PO row (blank delivered = 0).
  let headerRow = -1;
  let nameIdx = -1;
  let remainingIdx = -1;
  let orderedIdx = -1;
  let deliveredIdx = -1;
  for (let i = 0; i < Math.min(table.length, 10); i++) {
    const headers = (table[i] || []).map((header) => header.trim());
    const foundName = findHeader(
      headers,
      ["Mã", "Sản phẩm", "Tên sản phẩm", "Mã sản phẩm", "Product"],
      /^(ma|san pham|ten san pham|ma san pham)$/,
    );
    const foundRemaining = findHeader(
      headers,
      ["Số lượng còn lại", "Còn lại", "Chưa về", "Remaining"],
      /(^| )(so luong con lai|con lai|chua ve)( |$)/,
    );
    const foundOrdered = findHeader(
      headers,
      ["Số lượng đơn", "Số lượng đặt", "Đã đặt", "Ordered"],
      /(so luong (don|dat)|da dat)/,
    );
    const foundDelivered = findHeader(
      headers,
      ["Tổng số lượng đã giao", "Số lượng đã giao", "Đã giao", "Đã về", "Delivered"],
      /(da giao|da ve)/,
    );
    if (foundName >= 0 && (foundRemaining >= 0 || (foundOrdered >= 0 && foundDelivered >= 0))) {
      headerRow = i;
      nameIdx = foundName;
      remainingIdx = foundRemaining;
      orderedIdx = foundOrdered;
      deliveredIdx = foundDelivered;
      break;
    }
  }

  if (headerRow < 0) {
    const namedRows = table.filter((row) => String(row[0] ?? "").trim());
    const positionalRows = namedRows.filter((row) => {
      if (row.length < 4) return false;
      try {
        parseRemaining(String(row[1] ?? ""));
        parseRemaining(String(row[2] ?? ""));
        parseRemaining(String(row[3] ?? ""));
        return true;
      } catch {
        return false;
      }
    });
    if (!namedRows.length || positionalRows.length / namedRows.length < 0.8) {
      throw new Error("File theo dõi hàng thiếu cột Mã hoặc Số lượng còn lại");
    }
    nameIdx = 0;
    remainingIdx = 3;
  }

  const pending = new Set<string>();
  for (const row of table.slice(headerRow + 1)) {
    const name = String(row[nameIdx] ?? "").trim();
    if (!name) continue;
    const remaining = remainingIdx >= 0
      ? parseRemaining(String(row[remainingIdx] ?? ""))
      : parseRemaining(String(row[orderedIdx] ?? "")) - parseRemaining(String(row[deliveredIdx] ?? ""));
    if (remaining > 0) {
      pending.add(normalizeVariantName(name));
    }
  }
  return pending;
}

export function filterSizeBreakAlerts(
  candidates: SizeBreakAlert[],
  pending: Set<string>,
  limit = 30,
): { alerts: SizeBreakAlert[]; excluded: number } {
  const kept: SizeBreakAlert[] = [];
  let excluded = 0;
  for (const candidate of candidates) {
    if (pending.has(normalizeVariantName(candidate.n))) {
      excluded++;
    } else {
      kept.push(candidate);
    }
  }
  return { alerts: kept.slice(0, limit), excluded };
}

export function formatSizeBreakList(
  alerts: SizeBreakAlert[],
  options: { excluded?: number; sheetError?: boolean } = {},
): string {
  const lines = alerts.length
    ? alerts.map((x) => `- ${x.n}: bán ${x.q}/7 ngày, tồn ${x.stock}`)
    : ["Không có size nào sắp gãy."];

  if (options.sheetError) {
    lines.push("Cảnh báo: chưa đối chiếu được file theo dõi hàng nên danh sách trên chưa lọc mã đã đặt hàng.");
  } else if (alerts.length) {
    lines.push(`Đã loại ${Number(options.excluded) || 0} mã đang chờ hàng về.`);
  }
  return lines.join("\n");
}

function sheetScore(sheet: StockSheetConfig): number {
  const name = normalizeHeader(sheet?.name);
  const description = normalizeHeader(sheet?.description);
  const url = String(sheet?.url || "");

  if (name === "data theo doi hang") return 100;
  if (url.includes(KNOWN_STOCK_SHEET_ID)) return 90;
  if (name.includes("theo doi hang")) return 80;
  if (
    description.includes("theo doi hang") ||
    (description.includes("con lai") && description.includes("dat") && description.includes("giao"))
  ) return 70;
  return 0;
}

/**
 * Prefer the stock-tracking sheet configured in Admin. Only fall back to the
 * built-in sheet when no configured sheet can be identified as that file; a
 * configured-but-broken sheet is surfaced as an error by the caller instead
 * of silently reading the old default.
 */
export function selectStockSheet(sheets: unknown): StockSheetConfig {
  const configured = Array.isArray(sheets) ? sheets.filter(Boolean) as StockSheetConfig[] : [];
  const ranked = configured
    .map((sheet) => ({ sheet, score: sheetScore(sheet) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);
  return ranked[0]?.sheet || DEFAULT_STOCK_SHEET;
}

export function stockSheetCsvUrl(sheet: StockSheetConfig, gidOverride?: string | null): string {
  const url = String(sheet?.url || "");
  const idMatch = url.match(/spreadsheets\/d\/([A-Za-z0-9_-]+)/);
  if (!idMatch) throw new Error("Sheet theo dõi hàng chưa có đường dẫn hợp lệ trong cài đặt bot");
  const gid = gidOverride ?? url.match(/[#&?]gid=(\d+)/)?.[1] ?? null;
  return `https://docs.google.com/spreadsheets/d/${idMatch[1]}/export?format=csv${gid ? `&gid=${gid}` : ""}`;
}

export function stockSheetHasGid(sheet: StockSheetConfig): boolean {
  return /[#&?]gid=\d+/.test(String(sheet?.url || ""));
}
