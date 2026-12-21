// Intent helpers for Zalo webhook routing.
//
// Vietnamese without diacritics makes "ảnh" (photo) and "anh" (pronoun)
// identical, and "nhận" (receive) and "nhắn" (message) identical. A loose
// anh+nhan match therefore hijacked private-reminder assignments such as
// "nhắc ... nhắn riêng cho anh" into the missing-image branch before the
// reminder handler could run. Keep image intent phrase-based instead.

const normalize = (text: string) =>
  ` ${String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()} `;

export function isOrderStockQuestion(text: string): boolean {
  const t = normalize(text);
  const hasOrderId =
    /\b\d{6,}\b/.test(t) ||
    /\bdon [a-z0-9]{6,}\b/.test(t) ||
    /\bdon (nay|do|tren)\b/.test(t);
  const asksStock =
    /\b(du|thieu)\b.*\bhang\b/.test(t) ||
    /\bhang\b.*\b(du|thieu)\b/.test(t) ||
    /\b(chua du|du chua|con thieu|thieu gi|chua co hang|co hang chua)\b/.test(t) ||
    /\bma nao\b.*\b(chua du|thieu|chua co)\b/.test(t);
  return hasOrderId && asksStock;
}

export function isImageLookupIntent(text: string): boolean {
  const t = normalize(text);
  // "Đơn 900000183 còn mã nào chưa đủ hàng" contains "mã nào" but is an
  // order-stock question, not a request to identify a product from a photo.
  if (isOrderStockQuestion(text)) return false;
  return (
    /\b(ma nao|ma gi|tim mau|tim san pham|tim vay)\b/.test(t) ||
    /\b(tim|check|kiem tra|nhan dien)\b.*\b(mau|vay|san pham)\b/.test(t) ||
    /\b(mau|vay|san pham)\b.*\b(ma nao|ma gi|tim|check|kiem tra|nhan dien|day la)\b/.test(t) ||
    /\banh (nay|tren|vua gui|em gui|gui|dinh kem)\b/.test(t) ||
    /\b(nhan duoc|nhan ra|thay) anh\b/.test(t) ||
    /\bday la (mau|vay|san pham)\b/.test(t)
  );
}

export function hasOtherMentionText(text: string): boolean {
  return /@\S/.test(String(text || "").replace(/@Bot WMS Announcement/gi, " "));
}
