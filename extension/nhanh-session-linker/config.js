// Cau hinh mac dinh cua extension lien ket phien Nhanh (v0.3.0).
// - edgeUrl: Edge Function nhanh-return-web cua WMS (allowlist cung trong
//   shared.js; background tu choi moi edgeUrl khac gia tri nay).
// - anonKey: DE TRONG CO CHU DICH. Anon key la khoa cong khai cua Supabase
//   nhung khong nam trong repo; WMS truyen runtime qua message LINK khi
//   Owner bam nut "Lien ket Nhanh" (kem ma ghep 1 lan). Background luu
//   config runtime vao chrome.storage.session (chi trong phien trinh
//   duyet, dong Chrome la mat) de popup fallback dung duoc.
// Khong ghi cookie/CSRF/ma ghep vao file nay.
globalThis.WMS_LINKER_CONFIG = {
  edgeUrl: 'https://infljrayvhidhfimksfp.supabase.co/functions/v1/nhanh-return-web',
  anonKey: '',
};
