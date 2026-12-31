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

// ---------------------------------------------------------------------------
// Chuẩn hoá PDF K80 của Nhanh.
//
// API printlabel type=k80 trả PDF mà trang có thể cao cố định theo khổ
// lớn (A5/A4) hoặc rộng hơn 80mm, nội dung thật chỉ chiếm một phần trang.
// Khi Chrome in "Vừa với giấy" lên giấy 4x6, chiều cao thừa làm cả bill
// bị thu hẹp ngang, chữ xuống dòng nhiều hơn bản in K80 trên web Nhanh.
// Edge vì vậy luôn tải PDF K80 về, đo hộp nội dung thật từ content
// stream, cắt khoảng trắng thừa rồi scale trang về đúng rộng 80mm.
// ---------------------------------------------------------------------------

export const K80_WIDTH_PT = 226.77; // 80mm
// Bill K80 thật của Nhanh cao ~184mm nên in "Vừa với giấy" lên tem
// 4x6 bị chiều cao ép, nội dung hẹp/dọc hơn bản HTML trên web Nhanh
// (HTML tự reflow tràn ngang). Chuẩn hoá vì vậy kéo ngang thêm 20%
// và nén dọc 6%: trang ra rộng ~96mm, nội dung tràn ngang rõ rệt mà
// chữ/mã vạch chỉ biến dạng nhẹ, vẫn quét/đọc tốt.
export const K80_STRETCH_X = 1.2;
export const K80_COMPRESS_Y = 0.94;
export const K80_OUTPUT_WIDTH_PT = K80_WIDTH_PT * K80_STRETCH_X;

export interface PdfContentBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export type PdfMatrix = [number, number, number, number, number, number];

const IDENTITY_MATRIX: PdfMatrix = [1, 0, 0, 1, 0, 0];

function composeMatrix(outer: PdfMatrix, inner: PdfMatrix): PdfMatrix {
  const [a, b, c, d, e, f] = outer;
  const [g, h, i, j, k, l] = inner;
  return [
    a * g + c * h,
    b * g + d * h,
    a * i + c * j,
    b * i + d * j,
    a * k + c * l + e,
    b * k + d * l + f,
  ];
}

function transformPoint(m: PdfMatrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function boxFromPoints(points: Array<[number, number]>): PdfContentBox | null {
  const valid = points.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
  if (!valid.length) return null;
  return {
    minX: Math.min(...valid.map((p) => p[0])),
    minY: Math.min(...valid.map((p) => p[1])),
    maxX: Math.max(...valid.map((p) => p[0])),
    maxY: Math.max(...valid.map((p) => p[1])),
  };
}

function mergeBoxes(boxes: Array<PdfContentBox | null | undefined>): PdfContentBox | null {
  const valid = boxes.filter((b): b is PdfContentBox =>
    !!b && [b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite) && b.maxX > b.minX && b.maxY > b.minY
  );
  if (!valid.length) return null;
  return {
    minX: Math.min(...valid.map((b) => b.minX)),
    minY: Math.min(...valid.map((b) => b.minY)),
    maxX: Math.max(...valid.map((b) => b.maxX)),
    maxY: Math.max(...valid.map((b) => b.maxY)),
  };
}

type PdfToken =
  | { type: "number"; value: number }
  | { type: "name"; value: string }
  | { type: "string"; bytes: number }
  | { type: "array"; items: PdfToken[] }
  | { type: "other"; value: string };

function tokenizePdfContent(content: string): Array<PdfToken | { type: "operator"; value: string }> {
  const tokens: Array<PdfToken | { type: "operator"; value: string }> = [];
  let i = 0;
  const isSpace = (ch: string) => /\s/.test(ch);
  const isDelimiter = (ch: string) => "()<>[]{}/%".includes(ch);

  const readLiteralString = (): number => {
    // content[i] === '('; trả số byte xấp xỉ của chuỗi.
    let depth = 1;
    let bytes = 0;
    i += 1;
    while (i < content.length && depth > 0) {
      const ch = content[i];
      if (ch === "\\") {
        const next = content[i + 1] || "";
        if (/[0-7]/.test(next)) {
          let j = i + 1;
          while (j < content.length && j < i + 4 && /[0-7]/.test(content[j])) j += 1;
          i = j;
        } else {
          i += next === "\r" && content[i + 2] === "\n" ? 3 : 2;
        }
        bytes += 1;
        continue;
      }
      if (ch === "(") depth += 1;
      if (ch === ")") depth -= 1;
      if (depth > 0) bytes += 1;
      i += 1;
    }
    return bytes;
  };

  const readToken = (): PdfToken | { type: "operator"; value: string } | null => {
    while (i < content.length) {
      const ch = content[i];
      if (isSpace(ch)) { i += 1; continue; }
      if (ch === "%") {
        while (i < content.length && content[i] !== "\n" && content[i] !== "\r") i += 1;
        continue;
      }
      break;
    }
    if (i >= content.length) return null;
    const ch = content[i];
    if (ch === "(") return { type: "string", bytes: readLiteralString() };
    if (ch === "<") {
      if (content[i + 1] === "<") {
        // Dictionary (inline image / marked content): bỏ qua cân bằng << >>.
        let depth = 0;
        while (i < content.length) {
          if (content.startsWith("<<", i)) { depth += 1; i += 2; continue; }
          if (content.startsWith(">>", i)) {
            depth -= 1;
            i += 2;
            if (depth <= 0) break;
            continue;
          }
          if (content[i] === "(") { readLiteralString(); continue; }
          i += 1;
        }
        return { type: "other", value: "dict" };
      }
      const end = content.indexOf(">", i);
      const hex = content.slice(i + 1, end < 0 ? content.length : end).replace(/\s+/g, "");
      i = end < 0 ? content.length : end + 1;
      return { type: "string", bytes: Math.ceil(hex.length / 2) };
    }
    if (ch === "[") {
      i += 1;
      const items: PdfToken[] = [];
      while (i < content.length) {
        while (i < content.length && isSpace(content[i])) i += 1;
        if (content[i] === "]") { i += 1; break; }
        const item = readToken();
        if (!item) break;
        if (item.type !== "operator") items.push(item);
      }
      return { type: "array", items };
    }
    if (ch === "]" || ch === ">" || ch === "{" || ch === "}") {
      i += 1;
      return { type: "other", value: ch };
    }
    if (ch === "/") {
      let j = i + 1;
      while (j < content.length && !isSpace(content[j]) && !isDelimiter(content[j])) j += 1;
      const name = content.slice(i + 1, j);
      i = j;
      return { type: "name", value: name };
    }
    let j = i;
    while (j < content.length && !isSpace(content[j]) && !isDelimiter(content[j])) j += 1;
    if (j === i) { i += 1; return { type: "other", value: ch }; }
    const word = content.slice(i, j);
    i = j;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) return { type: "number", value: Number(word) };
    return { type: "operator", value: word };
  };

  for (;;) {
    const token = readToken();
    if (!token) break;
    tokens.push(token);
  }
  return tokens;
}

export interface PdfContentBoxOptions {
  initialMatrix?: PdfMatrix;
  // Hộp trang (toạ độ tuyệt đối) để loại nền trắng phủ gần hết trang.
  pageBox?: PdfContentBox | null;
  // Form XObject: caller đệ quy vào stream con và trả hộp nội dung;
  // trả null nếu là image (parser tự lấy ô đơn vị biến đổi theo CTM).
  onXObject?: (name: string, matrix: PdfMatrix) => PdfContentBox | null;
}

// Đo hộp nội dung vẽ thật trong 1 content stream PDF: chữ (Tm/Td/Tj/TJ),
// đường/rect được tô hoặc kẻ (bỏ clip), image/form XObject (Do).
// Bề rộng chữ ước lượng theo số glyph; đủ chính xác để cắt trắng thừa
// với biên an toàn cộng thêm ở bước lập kế hoạch crop.
export function estimatePdfContentBox(content: string, options: PdfContentBoxOptions = {}): PdfContentBox | null {
  const boxes: PdfContentBox[] = [];
  let ctm: PdfMatrix = options.initialMatrix ? [...options.initialMatrix] as PdfMatrix : [...IDENTITY_MATRIX] as PdfMatrix;
  const stack: Array<{ ctm: PdfMatrix }> = [];
  let textMatrix: PdfMatrix = [...IDENTITY_MATRIX] as PdfMatrix;
  let lineMatrix: PdfMatrix = [...IDENTITY_MATRIX] as PdfMatrix;
  let fontSize = 12;
  let leading = 0;
  let pathPoints: Array<[number, number]> = [];
  let operands: PdfToken[] = [];

  const nums = (count: number): number[] => {
    const values = operands.filter((t): t is { type: "number"; value: number } => t.type === "number").map((t) => t.value);
    return values.slice(-count);
  };
  const addBox = (box: PdfContentBox | null) => { if (box) boxes.push(box); };
  const addTransformedRect = (m: PdfMatrix, x: number, y: number, w: number, h: number) => {
    addBox(boxFromPoints([
      transformPoint(m, x, y),
      transformPoint(m, x + w, y),
      transformPoint(m, x, y + h),
      transformPoint(m, x + w, y + h),
    ]));
  };
  const glyphCount = (bytes: number) => Math.max(1, bytes >= 4 && bytes % 2 === 0 ? bytes / 2 : bytes);
  const showText = (widthUnits: number) => {
    if (!(widthUnits > 0) || !(fontSize > 0)) return;
    const m = composeMatrix(ctm, textMatrix);
    // widthUnits tính theo 1/1000 em; hộp chữ lấy -0.25em..0.9em dọc.
    addTransformedRect(m, 0, -fontSize * 0.25, (widthUnits / 1000) * fontSize, fontSize * 1.15);
    const advance: PdfMatrix = [1, 0, 0, 1, (widthUnits / 1000) * fontSize, 0];
    textMatrix = composeMatrix(textMatrix, advance);
  };
  const stringWidthUnits = (bytes: number) => glyphCount(bytes) * 550;

  for (const token of tokenizePdfContent(String(content || ""))) {
    if (token.type !== "operator") { operands.push(token); continue; }
    const op = token.value;
    switch (op) {
      case "q":
        stack.push({ ctm });
        break;
      case "Q":
        ctm = stack.pop()?.ctm || ctm;
        break;
      case "cm": {
        const v = nums(6);
        if (v.length === 6) ctm = composeMatrix(ctm, v as PdfMatrix);
        break;
      }
      case "BT":
        textMatrix = [...IDENTITY_MATRIX] as PdfMatrix;
        lineMatrix = [...IDENTITY_MATRIX] as PdfMatrix;
        break;
      case "Tf": {
        const v = nums(1);
        if (v.length) fontSize = Math.abs(v[0]) || fontSize;
        break;
      }
      case "TL": {
        const v = nums(1);
        if (v.length) leading = v[0];
        break;
      }
      case "Tm": {
        const v = nums(6);
        if (v.length === 6) {
          textMatrix = v as PdfMatrix;
          lineMatrix = v as PdfMatrix;
        }
        break;
      }
      case "Td":
      case "TD": {
        const v = nums(2);
        if (v.length === 2) {
          if (op === "TD") leading = -v[1];
          const move: PdfMatrix = [1, 0, 0, 1, v[0], v[1]];
          lineMatrix = composeMatrix(lineMatrix, move);
          textMatrix = lineMatrix;
        }
        break;
      }
      case "T*": {
        const move: PdfMatrix = [1, 0, 0, 1, 0, -leading];
        lineMatrix = composeMatrix(lineMatrix, move);
        textMatrix = lineMatrix;
        break;
      }
      case "Tj":
      case "'":
      case '"': {
        const str = [...operands].reverse().find((t) => t.type === "string") as { type: "string"; bytes: number } | undefined;
        if (str) showText(stringWidthUnits(str.bytes));
        break;
      }
      case "TJ": {
        const arr = [...operands].reverse().find((t) => t.type === "array") as { type: "array"; items: PdfToken[] } | undefined;
        if (arr) {
          let width = 0;
          for (const item of arr.items) {
            if (item.type === "string") width += stringWidthUnits(item.bytes);
            else if (item.type === "number") width -= item.value;
          }
          showText(Math.max(0, width));
        }
        break;
      }
      case "m":
      case "l": {
        const v = nums(2);
        if (v.length === 2) pathPoints.push(transformPoint(ctm, v[0], v[1]));
        break;
      }
      case "c": {
        const v = nums(6);
        if (v.length === 6) {
          pathPoints.push(transformPoint(ctm, v[0], v[1]), transformPoint(ctm, v[2], v[3]), transformPoint(ctm, v[4], v[5]));
        }
        break;
      }
      case "v":
      case "y": {
        const v = nums(4);
        if (v.length === 4) pathPoints.push(transformPoint(ctm, v[0], v[1]), transformPoint(ctm, v[2], v[3]));
        break;
      }
      case "re": {
        const v = nums(4);
        if (v.length === 4) {
          pathPoints.push(
            transformPoint(ctm, v[0], v[1]),
            transformPoint(ctm, v[0] + v[2], v[1]),
            transformPoint(ctm, v[0], v[1] + v[3]),
            transformPoint(ctm, v[0] + v[2], v[1] + v[3]),
          );
        }
        break;
      }
      case "f":
      case "F":
      case "f*":
      case "B":
      case "B*":
      case "b":
      case "b*":
      case "S":
      case "s":
        addBox(boxFromPoints(pathPoints));
        pathPoints = [];
        break;
      case "W":
      case "W*":
      case "n":
        // Clip / kết thúc path không vẽ: không tính vào hộp nội dung.
        if (op === "n") pathPoints = [];
        break;
      case "Do": {
        const name = [...operands].reverse().find((t) => t.type === "name") as { type: "name"; value: string } | undefined;
        const formBox = name && options.onXObject ? options.onXObject(name.value, ctm) : null;
        if (formBox) addBox(formBox);
        else addTransformedRect(ctm, 0, 0, 1, 1);
        break;
      }
      case "BI":
        addTransformedRect(ctm, 0, 0, 1, 1);
        break;
      default:
        break;
    }
    operands = [];
  }

  if (!boxes.length) return null;
  const pageBox = options.pageBox;
  if (pageBox) {
    const pageW = pageBox.maxX - pageBox.minX;
    const pageH = pageBox.maxY - pageBox.minY;
    const smaller = boxes.filter((b) =>
      !((b.maxX - b.minX) > pageW * 0.92 && (b.maxY - b.minY) > pageH * 0.92)
    );
    // Nền trắng phủ gần hết trang không phải nội dung; chỉ giữ khi
    // không còn hộp nào khác (trang ảnh nguyên khổ).
    if (smaller.length) return mergeBoxes(smaller);
  }
  return mergeBoxes(boxes);
}

export interface K80PagePlan {
  cropX: number;
  cropY: number;
  cropWidth: number;
  cropHeight: number;
  scale: number;
  scaleX: number;
  scaleY: number;
  outputWidth: number;
  outputHeight: number;
  contentBox: PdfContentBox | null;
}

// Lập kế hoạch cắt/scale 1 trang K80 cho nội dung tràn ngang:
// - Có hộp nội dung: cắt sát nội dung + biên 6pt mỗi phía (không
//   phóng quá 1.5 lần), rồi kéo ngang 1.2 lần so với khổ 80mm và
//   nén dọc 0.94 để bill bớt dọc/hẹp khi in vừa tem 4x6.
// - Không đo được nội dung: trang rộng hơn 80mm thì cắt giữa 80mm,
//   trang hẹp hơn thì scale lên, vẫn áp kéo ngang/nén dọc như trên.
export function planK80PageNormalization(
  pageBox: PdfContentBox,
  contentBox: PdfContentBox | null,
): K80PagePlan {
  const pageW = Math.max(1, pageBox.maxX - pageBox.minX);
  const pageH = Math.max(1, pageBox.maxY - pageBox.minY);
  const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

  let cropX: number;
  let cropY: number;
  let cropWidth: number;
  let cropHeight: number;
  const box = contentBox ? mergeBoxes([{
    minX: clamp(contentBox.minX, pageBox.minX, pageBox.maxX),
    minY: clamp(contentBox.minY, pageBox.minY, pageBox.maxY),
    maxX: clamp(contentBox.maxX, pageBox.minX, pageBox.maxX),
    maxY: clamp(contentBox.maxY, pageBox.minY, pageBox.maxY),
  }]) : null;

  if (box && box.maxX - box.minX > 20 && box.maxY - box.minY > 20) {
    const margin = 6;
    // Cắt sát nội dung để nội dung tràn ngang hết khổ sau scale,
    // nhưng không phóng quá 1.5 lần (phòng khi đo thiếu hộp nội dung).
    cropWidth = Math.min(
      pageW,
      Math.max(box.maxX - box.minX + margin * 2, Math.min(pageW, K80_WIDTH_PT / 1.5)),
    );
    cropHeight = Math.min(pageH, box.maxY - box.minY + margin * 2);
    const centerX = (box.minX + box.maxX) / 2;
    cropX = clamp(centerX - cropWidth / 2, pageBox.minX, pageBox.maxX - cropWidth);
    cropY = clamp(box.minY - margin, pageBox.minY, pageBox.maxY - cropHeight);
  } else if (pageW > K80_WIDTH_PT) {
    cropWidth = K80_WIDTH_PT;
    cropHeight = pageH;
    cropX = pageBox.minX + (pageW - cropWidth) / 2;
    cropY = pageBox.minY;
  } else {
    cropWidth = pageW;
    cropHeight = pageH;
    cropX = pageBox.minX;
    cropY = pageBox.minY;
  }

  const scaleY = (K80_WIDTH_PT / cropWidth) * K80_COMPRESS_Y;
  const scaleX = (K80_WIDTH_PT / cropWidth) * K80_STRETCH_X;
  return {
    cropX,
    cropY,
    cropWidth,
    cropHeight,
    scale: scaleY,
    scaleX,
    scaleY,
    outputWidth: K80_OUTPUT_WIDTH_PT,
    outputHeight: Math.max(36, cropHeight * scaleY),
    contentBox: box,
  };
}
