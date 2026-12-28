// Cau hinh extension lien ket phien Nhanh (slice B).
// Dien 2 gia tri nay truoc khi cai (anon key la khoa cong khai cua Supabase,
// KHONG phai service_role; ma ghep 1 lan moi la thu bao ve action link).
// Khong ghi cookie/CSRF/ma ghep vao file nay.
window.WMS_LINKER_CONFIG = {
  // Vi du: 'https://<project-ref>.supabase.co/functions/v1/nhanh-return-web'
  edgeUrl: '',
  // Anon key cua project Supabase WMS (VITE_SUPABASE_ANON_KEY).
  anonKey: '',
};
