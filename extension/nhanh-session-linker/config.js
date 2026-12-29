// Cau hinh mac dinh extension tu tick Nhanh (v0.4.2).
// - edgeUrl: Edge Function nhanh-return-web cua WMS (allowlist cung trong
//   shared.js; background tu choi moi edgeUrl khac gia tri nay).
// - anonKey: DE TRONG CO CHU DICH. Anon key la khoa cong khai cua Supabase
//   nhung khong nam trong repo; WMS truyen runtime qua message
//   WMS_PAIR_NHANH_DEVICE / WMS_NHANH_WAKE. Background luu edgeUrl+anonKey
//   vao chrome.storage.local (cung deviceToken tu sinh) de alarm poll 30s
//   song qua khoi dong lai Chrome.
// Khong ghi cookie/CSRF/ma ghep/deviceToken vao file nay.
globalThis.WMS_LINKER_CONFIG = {
  edgeUrl: 'https://infljrayvhidhfimksfp.supabase.co/functions/v1/nhanh-return-web',
  anonKey: '',
};
