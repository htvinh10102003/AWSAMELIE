import JsBarcode from 'jsbarcode';

// Tem barcode san pham: kho 3 tem 105x22mm (moi tem 35x22mm), liner 0.
// In so tem bang SL hoan ky vong cua dong dang mo; toi thieu 1 tem.
export const PRODUCT_BARCODE_LABEL = { pageWidthMm: 105, pageHeightMm: 22, labelWidthMm: 35, labelsPerRow: 3 };

const escapeHtml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export function productBarcodeCopies(line) {
  const qty = Number(line?.expectedReturn ?? line?.quantity ?? 1);
  return Math.max(1, Math.min(99, Math.floor(Number.isFinite(qty) ? qty : 1)));
}

export function buildProductBarcodePrintHtml({ name, code, copies = 1, barcodeSvg = '' } = {}) {
  const { pageWidthMm, pageHeightMm, labelWidthMm, labelsPerRow } = PRODUCT_BARCODE_LABEL;
  const total = Math.max(1, Math.min(99, Math.floor(Number(copies) || 1)));
  const labels = Array.from({ length: total }, () => `
      <div class="label">
        <div class="shop">AMELIE</div>
        <div class="barcode">${barcodeSvg}</div>
        <div class="code">${escapeHtml(code)}</div>
        <div class="name">${escapeHtml(name)}</div>
      </div>`);
  const rows = [];
  for (let i = 0; i < labels.length; i += labelsPerRow) {
    const row = labels.slice(i, i + labelsPerRow);
    while (row.length < labelsPerRow) row.push('<div class="label"></div>');
    rows.push(`<div class="row">${row.join('')}</div>`);
  }
  return `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8">
<title>In barcode ${escapeHtml(code)}</title><style>
@page { size: ${pageWidthMm}mm ${pageHeightMm}mm; margin: 0; }
* { box-sizing: border-box; }
body { margin: 0; width: ${pageWidthMm}mm; background: #fff; font-family: Arial, sans-serif; }
.row { display: flex; width: ${pageWidthMm}mm; height: ${pageHeightMm}mm; page-break-after: always; overflow: hidden; }
.row:last-child { page-break-after: auto; }
.label { width: ${labelWidthMm}mm; height: ${pageHeightMm}mm; flex: 0 0 ${labelWidthMm}mm; padding: 1mm 1.2mm; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; overflow: hidden; }
.shop { font-size: 7px; font-weight: 700; line-height: 1; letter-spacing: .4px; }
.barcode { width: 100%; line-height: 0; margin-top: .5mm; }
.barcode svg { width: 100%; height: 9mm; display: block; }
.code { font-size: 8px; font-weight: 700; line-height: 1.15; word-break: break-all; }
.name { font-size: 8px; font-weight: 700; line-height: 1.15; margin-top: .3mm; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
</style></head><body>${rows.join('')}
<script>window.addEventListener('load',function(){setTimeout(function(){window.focus();window.print();},150);});</script>
</body></html>`;
}

function barcodeSvg(code) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  JsBarcode(svg, String(code), { format: 'CODE128', width: 1.2, height: 34, displayValue: false, margin: 0 });
  return svg.outerHTML;
}

// Mo cua so in ngay trong click de trinh duyet khong chan popup.
export function productBarcodeValue(line) {
  // Tem ton kho in product_inventories.product_code (barcode so 2000...),
  // khong in SKU order_products.product_code (26ATS9-...).
  return String(line?.barcode || '').trim();
}

export function openProductBarcodePrint(line) {
  const code = productBarcodeValue(line);
  if (!code) return { ok: false, error: 'Sản phẩm chưa có barcode để in.' };
  const printWindow = window.open('', '_blank');
  if (!printWindow) return { ok: false, error: 'Trình duyệt đang chặn cửa sổ in. Cho phép popup của WMS rồi bấm lại.' };
  try {
    const html = buildProductBarcodePrintHtml({
      name: line?.name || '', code, copies: productBarcodeCopies(line), barcodeSvg: barcodeSvg(code),
    });
    printWindow.document.open();
    printWindow.document.write(html);
    printWindow.document.close();
    return { ok: true, copies: productBarcodeCopies(line) };
  } catch {
    printWindow.close();
    return { ok: false, error: 'Không tạo được barcode để in.' };
  }
}
