// Manifest trang nhãn sàn dùng chung cho luồng gộp PDF ở Edge và web.
// Mỗi entry giữ đúng thứ tự đơn đầu vào; đơn lỗi có pageCount 0 và vẫn
// nằm trong manifest để web không tự suy luận 1 đơn = 1 trang.

export interface EcomLabelManifestEntry {
  orderId: string | number;
  pageCount?: number;
  ok?: boolean;
  error?: string;
}

export interface EcomLabelManifest {
  entries: Array<{ orderId: string; pageCount: number; ok: boolean; error?: string }>;
  pages: Array<{ orderId: string; pageIndex: number; firstPage: boolean }>;
  orders: Array<{
    orderId: string;
    pageCount: number;
    startPageIndex: number;
    firstPageIndex: number;
    endPageIndex: number;
  }>;
  totalPages: number;
  failures: Array<{ orderId: string; error: string }>;
  orderIds: string[];
}

export function buildEcomLabelManifest(entries: EcomLabelManifestEntry[]): EcomLabelManifest {
  const pages: EcomLabelManifest["pages"] = [];
  const orders: EcomLabelManifest["orders"] = [];
  const failures: EcomLabelManifest["failures"] = [];
  const orderIds: string[] = [];
  const normalizedEntries: EcomLabelManifest["entries"] = [];

  for (const entry of entries || []) {
    const orderId = String(entry?.orderId ?? "");
    const pageCount = Number(entry?.pageCount);
    const valid = entry?.ok !== false && Number.isInteger(pageCount) && pageCount > 0;
    if (!valid) {
      const error = String(entry?.error || "Không lấy được nhãn PDF.");
      failures.push({ orderId, error });
      normalizedEntries.push({ orderId, pageCount: 0, ok: false, error });
      continue;
    }
    const startPageIndex = pages.length;
    for (let i = 0; i < pageCount; i += 1) {
      pages.push({ orderId, pageIndex: pages.length, firstPage: i === 0 });
    }
    orders.push({
      orderId,
      pageCount,
      startPageIndex,
      firstPageIndex: startPageIndex,
      endPageIndex: pages.length - 1,
    });
    orderIds.push(orderId);
    normalizedEntries.push({ orderId, pageCount, ok: true });
  }

  return {
    entries: normalizedEntries,
    pages,
    orders,
    totalPages: pages.length,
    failures,
    orderIds,
  };
}

export function encodeEcomLabelManifestHeader(manifest: EcomLabelManifest): string {
  const entries = (manifest?.entries || []).map((entry) => (
    entry.ok
      ? [entry.orderId, entry.pageCount]
      : [entry.orderId, 0, entry.error || "Không lấy được nhãn PDF."]
  ));
  return encodeURIComponent(JSON.stringify({ v: 1, entries }));
}

export function decodeEcomLabelManifestHeader(
  value: string | null | undefined,
  expectedOrderIds?: Array<string | number>,
): EcomLabelManifest {
  if (!value) throw new Error("Edge chưa trả manifest trang nhãn nên dừng để tránh chèn/in nhầm đơn.");
  let parsed: any;
  try {
    parsed = JSON.parse(decodeURIComponent(value));
  } catch {
    throw new Error("Manifest trang nhãn từ Edge không đọc được nên dừng để tránh chèn/in nhầm đơn.");
  }
  if (parsed?.v !== 1 || !Array.isArray(parsed.entries) || parsed.entries.length === 0) {
    throw new Error("Manifest trang nhãn từ Edge không hợp lệ nên dừng để tránh chèn/in nhầm đơn.");
  }
  const entries = parsed.entries.map((entry: any) => {
    if (!Array.isArray(entry) || entry.length < 2) {
      throw new Error("Manifest trang nhãn từ Edge thiếu thông tin đơn/trang nên dừng để tránh chèn/in nhầm đơn.");
    }
    const orderId = String(entry[0] ?? "");
    const pageCount = Number(entry[1]);
    if (!orderId || !Number.isInteger(pageCount) || pageCount < 0) {
      throw new Error("Manifest trang nhãn từ Edge có số trang không hợp lệ nên dừng để tránh chèn/in nhầm đơn.");
    }
    return pageCount > 0
      ? { orderId, pageCount, ok: true }
      : { orderId, pageCount: 0, ok: false, error: String(entry[2] || "Không lấy được nhãn PDF.") };
  });
  if (Array.isArray(expectedOrderIds)) {
    const expected = expectedOrderIds.map(String);
    const actual = entries.map((entry: any) => entry.orderId);
    if (expected.length !== actual.length || expected.some((id, i) => id !== actual[i])) {
      throw new Error("Manifest trang nhãn không khớp thứ tự đơn đã yêu cầu nên dừng để tránh chèn/in nhầm đơn.");
    }
  }
  const manifest = buildEcomLabelManifest(entries);
  if (manifest.totalPages < 1) {
    throw new Error(`Không gộp được nhãn PDF nào. ${formatEcomLabelManifestFailures(manifest)}`);
  }
  return manifest;
}

export function manifestMatchesActualPageCount(
  manifest: EcomLabelManifest | null,
  actualPageCount: number,
): boolean {
  if (!manifest || manifest.totalPages !== actualPageCount) return false;
  if (!Array.isArray(manifest.pages) || manifest.pages.length !== actualPageCount) return false;
  if (!manifest.pages.every((page, i) => page.pageIndex === i)) return false;
  let cursor = 0;
  for (const order of manifest.orders || []) {
    if (order.startPageIndex !== cursor || order.firstPageIndex !== cursor) return false;
    if (order.endPageIndex !== cursor + order.pageCount - 1) return false;
    for (let i = 0; i < order.pageCount; i += 1) {
      const page = manifest.pages[cursor + i];
      if (!page || page.orderId !== order.orderId || page.firstPage !== (i === 0)) return false;
    }
    cursor += order.pageCount;
  }
  return cursor === actualPageCount;
}

export function firstPageIndexes(manifest: EcomLabelManifest): number[] {
  return (manifest?.pages || []).filter((page) => page.firstPage).map((page) => page.pageIndex);
}

export function formatEcomLabelManifestFailures(manifest: EcomLabelManifest): string {
  const failures = manifest?.failures || [];
  if (!failures.length) return "";
  return failures.map((failure) => `Đơn ${failure.orderId}: ${failure.error}`).join("; ");
}
