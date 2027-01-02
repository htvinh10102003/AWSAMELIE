// Dựng lại Bill K80 theo bố cục HTML của Nhanh (trang pickup
// typePrint=k80): chữ thoáng, lề rõ, bảng hàng thẳng cột
// HÀNG HÓA / SL / Giá. PDF API printlabel type=k80 của Nhanh tự nó
// đã bó hẹp dọc (nội dung wrap ở khổ hẹp rồi mới scale), kéo giãn
// ngang không sửa được chỗ xuống dòng nên WMS tự vẽ trang từ dữ
// liệu đơn Nhanh (order/list) thay vì dùng PDF đó.

export const K80_BILL_WIDTH_PT = 226.77; // 80mm
export const K80_BILL_MARGIN_PT = 13;
export const K80_BILL_FONT_SIZE = 9.5;
export const K80_BILL_LINE_HEIGHT = 13.4;
// Trang cao theo nội dung thật, không ép tối thiểu 80x120mm nữa:
// ép chiều cao làm nội dung dồn lên trên và khung ghi chú tụt đáy.
export const K80_BILL_MIN_HEIGHT_PT = 0;

export interface K80BillProduct {
  name: string;
  quantity: number;
  price: number;
}

export interface K80BillModel {
  orderId: string;
  shopName: string;
  codAmount: number;
  senderLine: string;
  recipientLine: string;
  products: K80BillProduct[];
  customerShipFee: number;
  discount: number;
  total: number;
  note: string;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const clean = (v: unknown): string => String(v ?? "").replace(/\s+/g, " ").trim();

export function formatK80Money(value: number): string {
  return Math.round(num(value)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

// raw: 1 dòng order/list của Nhanh ({info, carrier, payment,
// products, shippingAddress}) hoặc raw_data đã lưu trong WMS (cùng
// shape, có thể bọc thêm .data). fallback: cột gọn trên orders khi
// raw thiếu (đơn cũ raw_data bị dọn).
export function buildK80BillModel(raw: any, fallback: any = {}): K80BillModel | null {
  const d = raw?.data && !raw?.shippingAddress && !raw?.info ? raw.data : raw;
  const orderId = clean(d?.info?.id ?? d?.id ?? fallback?.id);
  if (!orderId) return null;
  const depotId = num(d?.info?.depotId ?? fallback?.depot_id);
  const shopName = depotId === 225005 ? "Lunara" : "Amelie";
  const ship = d?.shippingAddress || {};
  const recipientName = clean(ship.name || fallback?.customer_name);
  const recipientPhone = clean(ship.mobile || fallback?.customer_phone);
  const recipientAddress = clean(
    [ship.address || fallback?.customer_address, ship.location]
      .map(clean)
      .filter(Boolean)
      .filter((part, i, arr) => arr.indexOf(part) === i)
      .join(" - "),
  );
  const rawProducts = Array.isArray(d?.products) ? d.products : [];
  const products: K80BillProduct[] = rawProducts
    .map((p: any) => ({
      name: clean(p?.name || p?.product_name),
      quantity: num(p?.quantity) || 1,
      price: num(p?.price ?? p?.displaySalePrice),
    }))
    .filter((p: K80BillProduct) => p.name);
  if (!products.length && Array.isArray(fallback?.order_products)) {
    for (const p of fallback.order_products) {
      const name = clean(p?.product_name);
      if (name) products.push({ name, quantity: num(p?.quantity) || 1, price: num(p?.price) });
    }
  }
  const gross = products.reduce((sum, p) => sum + p.price * p.quantity, 0);
  const discount = num(d?.payment?.discount?.amount) ||
    rawProducts.reduce((sum: number, p: any) => sum + num(p?.discount ?? p?.discountAmount), 0);
  return {
    orderId,
    shopName,
    codAmount: num(d?.payment?.codAmount ?? fallback?.cod_amount),
    senderLine: `${shopName} - 0363101697 - Số 20 Ngõ 126 Mễ Trì Hạ - Phường Mễ Trì, Quận Nam Từ Liêm, Hà Nội`,
    recipientLine: [recipientName, recipientPhone, recipientAddress].filter(Boolean).join(" - "),
    products,
    customerShipFee: num(d?.carrier?.customerShipFee),
    discount,
    total: gross,
    // Ghi chú in trên bill là description; private_description là
    // ghi chú nội bộ (thường là mốc thời gian) nên không in. Giữ
    // xuống dòng như bill Nhanh (địa chỉ nước ngoài nhiều dòng).
    note: String(d?.description ?? fallback?.description ?? "")
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((line) => line.replace(/[ \t]+/g, " ").trim())
      .filter(Boolean)
      .join("\n"),
  };
}

export type K80Measure = (text: string, bold: boolean, size: number) => number;

export interface K80TextRun {
  text: string;
  bold: boolean;
  x: number;
  size: number;
}

export interface K80LayoutLine {
  yTop: number;
  runs: K80TextRun[];
}

export interface K80Layout {
  width: number;
  height: number;
  contentBottom: number;
  lines: K80LayoutLine[];
  barcode: { x: number; yTop: number; width: number; height: number };
  columns: { nameX: number; nameWidth: number; qtyCenterX: number; priceRightX: number };
}

// Wrap 1 đoạn gồm nhãn đậm + nội dung thường thành các dòng vừa
// khổ, giữ nhãn ở đầu dòng đầu (giống HTML Nhanh).
function wrapSegments(
  segments: Array<{ text: string; bold: boolean }>,
  maxWidth: number,
  measure: K80Measure,
  size: number,
): Array<Array<{ text: string; bold: boolean }>> {
  const words: Array<{ text: string; bold: boolean }> = [];
  for (const seg of segments) {
    for (const word of seg.text.split(/\s+/).filter(Boolean)) words.push({ text: word, bold: seg.bold });
  }
  const lines: Array<Array<{ text: string; bold: boolean }>> = [];
  let cur: Array<{ text: string; bold: boolean }> = [];
  let curWidth = 0;
  const spaceW = measure(" ", false, size);
  for (const word of words) {
    const w = measure(word.text, word.bold, size);
    if (cur.length && curWidth + spaceW + w > maxWidth) {
      lines.push(cur);
      cur = [word];
      curWidth = w;
    } else {
      curWidth += (cur.length ? spaceW : 0) + w;
      cur.push(word);
    }
  }
  if (cur.length) lines.push(cur);
  // Gộp từ cùng đậm/thường liền nhau thành run để vẽ ít lệnh hơn.
  return lines.map((line) => {
    const runs: Array<{ text: string; bold: boolean }> = [];
    for (const word of line) {
      const last = runs[runs.length - 1];
      if (last && last.bold === word.bold) last.text += ` ${word.text}`;
      else runs.push({ ...word });
    }
    return runs;
  });
}

export function layoutK80Bill(model: K80BillModel, measure: K80Measure, options: { reserveBottom?: number } = {}): K80Layout {
  const width = K80_BILL_WIDTH_PT;
  const margin = K80_BILL_MARGIN_PT;
  const contentWidth = width - margin * 2;
  const size = K80_BILL_FONT_SIZE;
  const lineH = K80_BILL_LINE_HEIGHT;
  const lines: K80LayoutLine[] = [];
  let y = margin;

  const pushWrapped = (segments: Array<{ text: string; bold: boolean }>, maxWidth = contentWidth, x = margin) => {
    for (const runs of wrapSegments(segments, maxWidth, measure, size)) {
      let runX = x;
      const placed: K80TextRun[] = runs.map((run) => {
        const placedRun = { text: run.text, bold: run.bold, x: runX, size };
        runX += measure(run.text, run.bold, size) + measure(" ", false, size);
        return placedRun;
      });
      lines.push({ yTop: y, runs: placed });
      y += lineH;
    }
  };
  const pushCentered = (text: string, bold: boolean, fontSize: number, height: number) => {
    const w = measure(text, bold, fontSize);
    lines.push({ yTop: y, runs: [{ text, bold, x: (width - w) / 2, size: fontSize }] });
    y += height;
  };

  // Đầu bill: tên shop, mã vạch mã đơn, mã đơn — căn giữa như Nhanh.
  pushCentered(model.shopName, false, 11, 15);
  const barcode = { x: (width - 112) / 2, yTop: y, width: 112, height: 25 };
  y += barcode.height + 2;
  pushCentered(model.orderId, true, 9.8, 14);
  y += 8;

  pushWrapped([
    { text: "Tổng thu:", bold: true },
    { text: formatK80Money(model.codAmount), bold: false },
  ]);
  pushWrapped([
    { text: "Người gửi:", bold: true },
    { text: model.senderLine, bold: false },
  ]);
  y += 2;
  pushWrapped([
    { text: "Người nhận:", bold: true },
    { text: model.recipientLine, bold: false },
  ]);
  y += 4;

  // Bảng hàng: tên tràn cột trái, SL căn giữa cột riêng, Giá căn
  // phải — thẳng cột kể cả khi tên SP xuống dòng.
  const columns = {
    nameX: margin,
    nameWidth: 126,
    qtyCenterX: margin + 126 + 18,
    priceRightX: width - margin,
  };
  const headerRuns: K80TextRun[] = [
    { text: "HÀNG HÓA", bold: true, x: columns.nameX, size },
    { text: "SL", bold: true, x: columns.qtyCenterX - measure("SL", true, size) / 2, size },
    { text: "Giá", bold: true, x: columns.priceRightX - measure("Giá", true, size), size },
  ];
  lines.push({ yTop: y, runs: headerRuns });
  y += lineH + 3;
  for (const product of model.products) {
    const nameLines = wrapSegments([{ text: product.name, bold: false }], columns.nameWidth, measure, size);
    const qtyText = String(product.quantity);
    const priceText = formatK80Money(product.price);
    nameLines.forEach((runs, i) => {
      const placed: K80TextRun[] = runs.map((run) => ({ text: run.text, bold: run.bold, x: columns.nameX, size }));
      if (i === 0) {
        placed.push({
          text: qtyText, bold: false, size,
          x: columns.qtyCenterX - measure(qtyText, false, size) / 2,
        });
        placed.push({
          text: priceText, bold: false, size,
          x: columns.priceRightX - measure(priceText, false, size),
        });
      }
      lines.push({ yTop: y, runs: placed });
      y += lineH;
    });
    y += 6;
  }

  // Tổng kết theo HTML Nhanh: phí ship viết liền sau nhãn; chiết
  // khấu/tổng tiền/ghi chú dùng cột nhãn + cột giá trị riêng. Cột
  // giá trị đo từ nhãn dài nhất để số không bao giờ đè lên nhãn.
  pushWrapped([
    { text: "Phí Ship báo khách:", bold: true },
    ...(model.customerShipFee > 0 ? [{ text: formatK80Money(model.customerShipFee), bold: false }] : []),
  ]);
  const labelWidth = Math.max(
    measure("Chiết Khấu:", true, size),
    measure("Tổng Tiền:", true, size),
    measure("Ghi Chú:", true, size),
  );
  const valueX = margin + labelWidth + 8;
  const pushTotal = (label: string, value: string) => {
    lines.push({
      yTop: y,
      runs: [
        { text: label, bold: true, x: margin, size },
        ...(value ? [{ text: value, bold: false, x: valueX, size }] : []),
      ],
    });
    y += lineH;
  };
  // Nhanh để trống chiết khấu khi bằng 0.
  pushTotal("Chiết Khấu:", model.discount > 0 ? formatK80Money(model.discount) : "");
  pushTotal("Tổng Tiền:", formatK80Money(model.total));
  if (model.note) {
    const noteLines = model.note.split("\n").filter(Boolean);
    noteLines.forEach((noteLine, index) => {
      const wrapped = wrapSegments(
        [{ text: noteLine, bold: false }],
        width - margin - valueX,
        measure,
        size,
      );
      wrapped.forEach((runs, wrapIndex) => {
        const placed: K80TextRun[] = [];
        if (index === 0 && wrapIndex === 0) {
          placed.push({ text: "Ghi Chú:", bold: true, x: margin, size });
        }
        let runX = valueX;
        for (const run of runs) {
          placed.push({ text: run.text, bold: run.bold, x: runX, size });
          runX += measure(run.text, run.bold, size) + measure(" ", false, size);
        }
        lines.push({ yTop: y, runs: placed });
        y += lineH;
      });
    });
  } else {
    pushTotal("Ghi Chú:", "");
  }

  const contentBottom = y;
  return {
    width,
    height: Math.max(K80_BILL_MIN_HEIGHT_PT, contentBottom + Math.max(0, options.reserveBottom || 0) + margin),
    contentBottom,
    lines,
    barcode,
    columns,
  };
}

// Code 128 subset B cho mã đơn (toàn số/chữ ASCII). Trả dãy độ rộng
// vạch/trắng xen kẽ bắt đầu bằng vạch, gồm start/checksum/stop.
const CODE128_PATTERNS = [
  "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213",
  "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221", "223211", "221132",
  "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211",
  "212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
  "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121", "313121", "211331",
  "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111",
  "314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214",
  "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
  "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
  "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141",
  "114131", "311141", "411131", "211412", "211214", "211232", "2331112",
];

export function code128BarWidths(text: string): number[] {
  const value = String(text || "");
  const codes = [104]; // Start B
  for (const ch of value) {
    const code = ch.charCodeAt(0) - 32;
    codes.push(code >= 0 && code <= 94 ? code : 0);
  }
  let checksum = codes[0];
  for (let i = 1; i < codes.length; i += 1) checksum += codes[i] * i;
  codes.push(checksum % 103, 106); // checksum + Stop
  const widths: number[] = [];
  for (const code of codes) {
    for (const digit of CODE128_PATTERNS[code]) widths.push(Number(digit));
  }
  return widths;
}
