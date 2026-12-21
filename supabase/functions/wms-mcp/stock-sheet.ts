// Shared stock-sheet parsing for zalo-notify and wms-mcp.
// Keep the copy in ../wms-mcp/stock-sheet.ts byte-identical: the deploy
// helper uploads only one function directory, so ../_shared is unavailable.

export type StockSheetRow = {
  name: string;
  ordered: string;
  delivered: string;
  remaining: string;
  orderDate: string;
  po: string;
  expectedReturnDate: string;
};

export type StockSheetResult = {
  headers: string[];
  rows: StockSheetRow[];
  hasExpectedReturnDateColumn: boolean;
  hasOrderDateColumn: boolean;
  hasPoColumn: boolean;
};

const MISSING_COLUMN = "__MISSING_COLUMN__";

export function parseCsv(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  const text = String(csv || "").replace(/^\uFEFF/, "");

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell === "") {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

export function normalizeHeader(value: unknown): string {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function findColumn(headers: string[], aliases: string[], pattern?: RegExp): number {
  const normalized = headers.map(normalizeHeader);
  for (const alias of aliases) {
    const idx = normalized.indexOf(normalizeHeader(alias));
    if (idx >= 0) return idx;
  }
  if (pattern) return normalized.findIndex((h) => pattern.test(h));
  return -1;
}

function cellValue(row: string[], idx: number): string {
  if (idx < 0) return MISSING_COLUMN;
  return String(row[idx] ?? "").trim();
}

function quantity(value: string): string {
  if (value === MISSING_COLUMN) return "Sheet không có cột này";
  return value || "0";
}

function filledOrMissing(value: string): string {
  if (value === MISSING_COLUMN) return "Sheet không có cột này";
  return value || "chưa điền";
}

export function readStockSheet(csv: string, code: string): StockSheetResult {
  const table = parseCsv(csv);
  const headers = (table[0] || []).map((h) => h.trim());
  const wanted = normalizeHeader(code);

  const nameIdx = findColumn(headers, ["Mã", "Sản phẩm", "Tên sản phẩm", "Mã sản phẩm", "Product"], /^(ma|san pham|ten san pham)$/);
  const orderedIdx = findColumn(headers, ["Số lượng đơn", "Số lượng đặt", "Đã đặt", "Đặt", "Ordered"], /(so luong (don|dat)|da dat)/);
  const deliveredIdx = findColumn(headers, ["Tổng số lượng đã giao", "Số lượng đã giao", "Đã giao", "Đã về", "Delivered"], /(da giao|da ve)/);
  const remainingIdx = findColumn(headers, ["Số lượng còn lại", "Còn lại", "Chưa về", "Remaining"], /(con lai|chua ve)/);
  const expectedIdx = findColumn(
    headers,
    ["Dự kiến trả hàng", "Dự kiến về", "Ngày dự kiến về", "Ngày dự kiến trả hàng", "Dự kiến hàng về", "Ngày dự kiến hàng về", "Lịch hàng về", "Expected return date"],
    /(du kien.*(tra hang|hang ve|ve)|lich hang ve|ngay ve du kien)/,
  );
  const poIdx = findColumn(headers, ["Po đặt hàng", "PO", "Mã PO", "Lệnh đặt hàng", "Purchase order"], /^(po|ma po|po dat hang|lenh dat hang)$/);
  const orderDateIdx = findColumn(headers, ["Ngày", "Ngày đặt", "Ngày đặt hàng", "Order date"], /^(ngay|ngay dat|ngay dat hang)$/);

  const rows: StockSheetRow[] = [];
  for (const row of table.slice(1)) {
    const name = String(row[nameIdx >= 0 ? nameIdx : 0] ?? "").trim();
    if (!name) continue;
    const tokens = normalizeHeader(name).split(" ").filter(Boolean);
    if (wanted && !tokens.includes(wanted)) continue;
    rows.push({
      name,
      ordered: cellValue(row, orderedIdx),
      delivered: cellValue(row, deliveredIdx),
      remaining: cellValue(row, remainingIdx),
      orderDate: cellValue(row, orderDateIdx),
      po: cellValue(row, poIdx),
      expectedReturnDate: cellValue(row, expectedIdx),
    });
  }

  return {
    headers,
    rows,
    hasExpectedReturnDateColumn: expectedIdx >= 0,
    hasOrderDateColumn: orderDateIdx >= 0,
    hasPoColumn: poIdx >= 0,
  };
}

export function formatStockSheet(csv: string, code: string): string {
  const result = readStockSheet(csv, code);
  if (!result.rows.length) return `Không tìm thấy mã ${code} trong sheet theo dõi hàng`;
  const headerText = result.headers.map((h) => h || "(trống)").join(", ");
  const lines = result.rows.map((r) =>
    `- Mã: ${r.name}; Đặt: ${quantity(r.ordered)}; Đã giao/đã về: ${quantity(r.delivered)}; Còn lại/chưa về: ${quantity(r.remaining)}; Ngày đặt: ${filledOrMissing(r.orderDate)}; PO: ${filledOrMissing(r.po)}; Dự kiến trả hàng: ${filledOrMissing(r.expectedReturnDate)}`
  );
  return `Sheet theo dõi hàng, header thật: ${headerText}\n${lines.join("\n")}`;
}

const SIZE_SUFFIX = /^(.*) - (XS|S|M|L|XL|XXL|XXXL|Freesize|Free size)$/i;

function metadataText(row: StockSheetRow): string {
  return `PO ${filledOrMissing(row.po)}, đặt ${filledOrMissing(row.orderDate)}, dự kiến trả hàng: ${filledOrMissing(row.expectedReturnDate)}`;
}

export function formatCheckHang(csv: string, code: string): string {
  const result = readStockSheet(csv, code);
  if (!result.rows.length) return `Không tìm thấy mã ${code} trong sheet theo dõi hàng`;

  const groups = new Map<string, { row: StockSheetRow; size: string }[]>();
  for (const row of result.rows) {
    const match = row.name.match(SIZE_SUFFIX);
    const base = match ? match[1].trim() : row.name;
    const size = match ? match[2].trim() : "";
    if (!groups.has(base)) groups.set(base, []);
    groups.get(base)!.push({ row, size });
  }

  const blocks = [...groups.entries()].map(([base, items]) => {
    const metadata = items.map(({ row }) => metadataText(row));
    const sameMetadata = metadata.every((m) => m === metadata[0]);
    const lines = items.map(({ row, size }, i) => {
      const prefix = size ? `-${size}` : "-";
      const detail = sameMetadata ? "" : ` (${metadata[i]})`;
      return `${prefix} đặt ${quantity(row.ordered)}, đã về ${quantity(row.delivered)}, chưa về ${quantity(row.remaining)}${detail}`;
    });
    return sameMetadata
      ? `Mã ${base}, ${metadata[0]}\n${lines.join("\n")}`
      : `Mã ${base}\n${lines.join("\n")}`;
  });
  return blocks.join("\n\n");
}
