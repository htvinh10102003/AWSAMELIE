-- ============================================================================
-- Migration 2026-12-08 — Bang system_secrets: Secret Key Nhanh + ma verify
-- webhook chinh tren web Admin (chay bang tay trong Supabase Dashboard >
-- SQL Editor).
--
-- Boi canh: tu dot siet bao mat 2026-12-07, 2 secret nay chuyen sang Edge
-- Secrets (NHANH_SECRET_KEY, NHANH_WEBHOOK_VERIFY_TOKEN) nen Admin chi
-- hien "da cai" chu khong sua duoc — moi lan doi phai vao Dashboard.
-- Vinh muon sua ngay tren web (2026-12-08, "chinh cho de").
--
-- Thiet ke (Vinh duyet 2026-12-08):
-- - Bang RIENG, KHONG dung lai system_configs (bang do RLS dang TAT theo
--   quyet dinh cua Vinh nen anon key doc duoc het — ghi secret vao do la
--   mo lai dung lo hong dot audit 07/12).
-- - RLS BAT chi tren bang nay; policy chi Owner (role 'owner' hoac email
--   contact.hotavinh@gmail.com trong JWT app_metadata) duoc doc/ghi.
--   Anon khong co quyen gi; tai khoan khac (ke ca Quan ly / super_admin)
--   SELECT tra ve 0 dong, upsert bi chan.
-- - Edge doc bang service-role client (bypass RLS) nen khong bi anh huong.
-- - Thu tu doc trong edge: system_secrets truoc, Edge Secret cu lam du
--   phong khi bang chua co gia tri — dang chay khong gian doan trong luc
--   chuyen doi. Khong xoa Edge Secret cu.
-- - KHONG seed gia tri that trong migration nay: Owner paste 2 gia tri
--   vao Admin sau khi chay migration; truoc do edge dung Edge Secret cu.
-- - Frontend KHONG BAO GIO doc cot value — chi select('key') de hien
--   "da cai / chua cai". Gia tri moi chi di 1 chieu: o password -> upsert.
-- ============================================================================

create table if not exists public.system_secrets (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

-- RLS BAT chi tren bang nay (cac bang khac giu nguyen theo quyet dinh cua Vinh).
alter table public.system_secrets enable row level security;

-- Anon khong co quyen gi tren bang nay; authenticated chi duoc nhung gi
-- policy cho phep (service role bypass RLS nen edge van doc duoc).
revoke all on public.system_secrets from anon, authenticated;
grant select, insert, update, delete on public.system_secrets to authenticated;

-- Chi Owner duoc doc/ghi (ca 4 tac vu). Ghi theo dung logic isOwnerUser
-- trong src/lib/permissions.js: role 'owner' hoac email owner.
drop policy if exists "system_secrets_owner_only" on public.system_secrets;
create policy "system_secrets_owner_only"
  on public.system_secrets
  for all
  to authenticated
  using (
    (auth.jwt() -> 'app_metadata' ->> 'role') = 'owner'
    or (auth.jwt() -> 'app_metadata' ->> 'email') = 'contact.hotavinh@gmail.com'
  )
  with check (
    (auth.jwt() -> 'app_metadata' ->> 'role') = 'owner'
    or (auth.jwt() -> 'app_metadata' ->> 'email') = 'contact.hotavinh@gmail.com'
  );

-- Kiem tra sau khi chay:
--   select key, length(value) as do_dai_gia_tri, updated_at
--     from public.system_secrets;
--   -- truoc khi Owner paste gia tri vao Admin: 0 dong la dung.
--   -- Owner dang nhap web: Admin hien "Chua cai" + o nhap.
--   -- Tai khoan khac: select tra 0 dong, upsert bi chan (RLS).
