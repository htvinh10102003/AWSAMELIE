// Cấu hình overlay vị trí kệ dùng chung cho bill Nhanh A6 và nhãn sàn.
// Tọa độ pt tính từ góc trên-trái của trang mẫu; khi trang thật khác khổ,
// layout tự co theo tỉ lệ và kẹp trong trang để không tràn/che barcode.
export const LOCATION_OVERLAY_CONFIG_KEY = 'print_location_overlay_config';

export const LOCATION_OVERLAY_SURFACES = [
  { id: 'bill', label: 'Bill Nhanh A6', pageWidth: 297, pageHeight: 420 },
  // K80 rộng 80mm, dài theo nội dung: preview 200mm, Y giữ tuyệt đối
  // từ trên khi bill thật dài/ngắn khác preview.
  { id: 'k80', label: 'Bill K80', pageWidth: 227, pageHeight: 567, variableHeight: true },
  { id: 'shopee', label: 'Nhãn Shopee', pageWidth: 283, pageHeight: 425 },
  { id: 'tiktok', label: 'Nhãn TikTok', pageWidth: 283, pageHeight: 425 },
  { id: 'lazada', label: 'Nhãn Lazada', pageWidth: 283, pageHeight: 425 },
];

export const DEFAULT_LOCATION_OVERLAY_CONFIG = {
  // Bill: đặt ở vùng bảng sản phẩm giữa bill, tránh barcode/địa chỉ/COD.
  bill: { x: 8, yTop: 190, width: 230, fontSize: 8.5 },
  k80: { x: 8, yTop: 300, width: 211, fontSize: 8.5 },
  // Nhãn sàn: đặt ở vùng nội dung hàng bên trái, tránh barcode trên,
  // địa chỉ, QR bên phải và chỉ dẫn giao hàng phía dưới.
  shopee: { x: 8, yTop: 218, width: 156, fontSize: 8 },
  tiktok: { x: 8, yTop: 218, width: 156, fontSize: 8 },
  lazada: { x: 8, yTop: 218, width: 156, fontSize: 8 },
};

const clamp = (value, min, max, fallback) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

export function normalizeLocationOverlayConfig(raw) {
  let parsed = raw;
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw); } catch { parsed = null; }
  }
  const out = {};
  for (const surface of LOCATION_OVERLAY_SURFACES) {
    const fallback = DEFAULT_LOCATION_OVERLAY_CONFIG[surface.id];
    const cfg = parsed?.[surface.id] || {};
    out[surface.id] = {
      x: clamp(cfg.x, 0, 500, fallback.x),
      yTop: clamp(cfg.yTop ?? cfg.y, 0, 700, fallback.yTop),
      width: clamp(cfg.width ?? cfg.boxWidth, 90, 340, fallback.width),
      fontSize: clamp(cfg.fontSize, 7, 14, fallback.fontSize),
    };
  }
  return out;
}

export function locationOverlaySurfaceForChannel(channel) {
  const key = String(channel || '');
  if (key === '42' || key.toLowerCase() === 'shopee') return 'shopee';
  if (key === '48' || key.toLowerCase() === 'tiktok') return 'tiktok';
  if (key === '41' || key.toLowerCase() === 'lazada') return 'lazada';
  return 'bill';
}

export function formatLocationOverlayLine(line) {
  if (typeof line === 'string') return line;
  const name = String(line?.name || line?.product_name || line?.product_code || 'Sản phẩm').trim();
  const qty = Number(line?.quantity ?? line?.qty) || 1;
  const location = String(line?.location || line?.location_code || '').trim();
  return `${name} x${qty} · ${location || 'Chưa có vị trí'}`;
}

function wrapLine(text, usable, fontSize, measure) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const wrapped = [];
  let cur = '';
  const pushLongWord = (word) => {
    let rest = word;
    while (rest && measure(rest, fontSize) > usable) {
      let cut = rest.length - 1;
      while (cut > 1 && measure(rest.slice(0, cut), fontSize) > usable) cut -= 1;
      wrapped.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    return rest;
  };
  for (const word of words) {
    const next = cur ? `${cur} ${word}` : word;
    if (measure(next, fontSize) <= usable) {
      cur = next;
    } else {
      if (cur) wrapped.push(cur);
      cur = measure(word, fontSize) <= usable ? word : pushLongWord(word);
    }
  }
  if (cur) wrapped.push(cur);
  return wrapped;
}

export function resolveLocationOverlayLayout({
  config,
  surface = 'bill',
  pageWidth,
  pageHeight,
  lines = [],
  measure = (text, fontSize) => String(text).length * fontSize * 0.52,
}) {
  const normalized = normalizeLocationOverlayConfig(config);
  const meta = LOCATION_OVERLAY_SURFACES.find((s) => s.id === surface) || LOCATION_OVERLAY_SURFACES[0];
  const cfg = normalized[meta.id];
  const scaleX = pageWidth / meta.pageWidth;
  const scaleY = meta.variableHeight ? 1 : pageHeight / meta.pageHeight;
  const fontSize = clamp(cfg.fontSize * Math.min(scaleX, scaleY), 7, 14, cfg.fontSize);
  const padding = 4;
  const lineHeight = fontSize * 1.22;
  const x = clamp(cfg.x * scaleX, 4, Math.max(4, pageWidth - 96), 4);
  const width = clamp(cfg.width * scaleX, 90, Math.max(90, pageWidth - x - 6), 156);
  const usable = Math.max(40, width - padding * 2);
  const formatted = (lines || []).map(formatLocationOverlayLine).filter(Boolean);
  let wrapped = formatted.flatMap((line) => {
    const splitAt = line.lastIndexOf(' · ');
    if (splitAt < 0) return wrapLine(line, usable, fontSize, measure);
    const head = line.slice(0, splitAt);
    const tail = line.slice(splitAt + 3);
    const headLines = wrapLine(head, usable, fontSize, measure);
    const last = headLines[headLines.length - 1] || '';
    if (last && measure(`${last} · ${tail}`, fontSize) <= usable) {
      headLines[headLines.length - 1] = `${last} · ${tail}`;
      return headLines;
    }
    return [...headLines, `· ${tail}`];
  });

  // Tối đa 10 dòng hiển thị; nhiều hơn thì gộp phần còn lại vào dòng cuối
  // để hộp không phình che barcode/thông tin quan trọng.
  const maxDisplayLines = 10;
  if (wrapped.length > maxDisplayLines) {
    const hidden = wrapped.length - maxDisplayLines + 1;
    wrapped = [...wrapped.slice(0, maxDisplayLines - 1), `… (+${hidden} dòng)`];
  }
  const boxHeight = Math.ceil(wrapped.length * lineHeight + padding * 2);
  let yTop = clamp(cfg.yTop * scaleY, 4, Math.max(4, pageHeight - boxHeight - 4), 4);
  if (yTop + boxHeight > pageHeight - 4) yTop = Math.max(4, pageHeight - boxHeight - 4);
  return { x, yTop, width, fontSize, padding, lineHeight, boxHeight, lines: wrapped };
}
