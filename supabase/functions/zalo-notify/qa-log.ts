// Che thong tin nhay cam truoc khi ghi QA log (zalo_qa_log): email va so
// dien thoai thanh [email]/[sdt]. Loi that: regex SDT cu
// /(?:\+?84|0)(?:[\s.-]?\d){8,10}\b/ an ca timestamp trong sql_used, vd
// '2026-12-01 00:00:00' thanh '2[sdt]:00:00', lam mat moc ngay cua SQL khi
// ra soat. Ban nay bao ve ngay/gio hop le (ISO yyyy-mm-dd, dd/mm/yyyy,
// dd-mm-yyyy, timestamp ISO co/khong mui gio) truoc khi che SDT, roi khoi
// phuc nguyen van. Placeholder [email]/[sdt] va gioi han 2000 ky tu giu
// nguyen nhu redactQa cu trong index.ts de thay the truc tiep.

const DATE_PLACEHOLDER = "\u0001";

function validDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function redactQaText(text: unknown, maxLength = 2000): string {
  let out = String(text ?? "");

  // Bao ve ngay/gio hop le khoi regex SDT. Timestamp truoc, ngay sau.
  const protectedDates: string[] = [];
  const protect = (whole: string, y: number, m: number, d: number): string => {
    if (!validDate(y, m, d)) return whole;
    protectedDates.push(whole);
    return `${DATE_PLACEHOLDER}${protectedDates.length - 1}${DATE_PLACEHOLDER}`;
  };
  out = out.replace(
    /\b(\d{4})-(\d{2})-(\d{2})[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?\b/g,
    (whole, y: string, m: string, d: string) => protect(whole, +y, +m, +d),
  );
  out = out.replace(
    /\b(\d{4})-(\d{2})-(\d{2})\b/g,
    (whole, y: string, m: string, d: string) => protect(whole, +y, +m, +d),
  );
  out = out.replace(
    /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g,
    (whole, d: string, m: string, y: string) => protect(whole, +y, +m, +d),
  );
  out = out.replace(
    /\b(\d{1,2})-(\d{1,2})-(\d{4})\b/g,
    (whole, d: string, m: string, y: string) => protect(whole, +y, +m, +d),
  );
  out = out.replace(
    /\b(\d{4})\/(\d{1,2})\/(\d{1,2})\b/g,
    (whole, y: string, m: string, d: string) => protect(whole, +y, +m, +d),
  );

  out = out.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[email]");

  // SDT Viet Nam: +84/84 + 9 so, hoac 0 + 8-10 so (di dong 10 so, co dinh
  // 11 so), cho phep dau cach/cham/gach giua cac nhom. Khong che khi dinh
  // lien chu/so phia truoc (ma van don, ID dai) hoac con so phia sau.
  out = out.replace(
    /(?<![\w+])(?:\+?84(?:[\s.-]?\d){9}|0(?:[\s.-]?\d){8,10})(?!\d)/g,
    "[sdt]",
  );

  out = out.replace(
    new RegExp(`${DATE_PLACEHOLDER}(\\d+)${DATE_PLACEHOLDER}`, "g"),
    (_whole, i: string) => protectedDates[Number(i)],
  );
  return out.slice(0, maxLength);
}

// Ten cu trong index.ts, de parent thay the 1-1 khi tich hop.
export const redactQa = redactQaText;
