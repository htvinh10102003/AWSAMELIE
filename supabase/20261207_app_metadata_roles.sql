-- ============================================================================
-- Migration 2026-12-07 — Batch 1 (Foundation): role/quyen sang app_metadata
-- CHAY BANG TAY trong Supabase Dashboard > SQL Editor. KHONG chay tu dong.
--
-- Ly do: moi check role truoc day doc user_metadata (is_owner / role),
-- ma bat ky user dang nhap nao cung tu sua duoc qua auth.updateUser.
-- Sau migration nay, role + quyen le chi nam trong raw_app_meta_data
-- (chi service_role ghi duoc) va moi code moi chi doc tu do.
--   contact.hotavinh@gmail.com  -> owner
--   contact@vinhstudio.io.vn    -> manager (Quản lý, moi)
--   hailonghd21@gmail.com       -> manager (Quản lý, moi)
--   warehouse@amelie.com.vn     -> admin
--   test@gmail.com              -> super_admin
--   vandon@amelie.com.vn        -> super_admin
-- RLS VAN TAT theo quyet dinh cua Vinh — file nay khong bat RLS.
-- ============================================================================

-- 1. Chuyen role sang app_metadata + xoa co cu khoi user_metadata.
--    COALESCE giu nguyen cac key app_metadata khac (neu co); phep '-' chi
--    xoa 2 key is_owner/role, giu full_name/avatar_url...
UPDATE auth.users
SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb)
    || '{"role":"owner","permissions":[]}'::jsonb,
    raw_user_meta_data = COALESCE(raw_user_meta_data, '{}'::jsonb)
    - 'is_owner' - 'role'
WHERE email = 'contact.hotavinh@gmail.com';

UPDATE auth.users
SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb)
    || '{"role":"manager","permissions":[]}'::jsonb,
    raw_user_meta_data = COALESCE(raw_user_meta_data, '{}'::jsonb)
    - 'is_owner' - 'role'
WHERE email = 'contact@vinhstudio.io.vn';

UPDATE auth.users
SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb)
    || '{"role":"manager","permissions":[]}'::jsonb,
    raw_user_meta_data = COALESCE(raw_user_meta_data, '{}'::jsonb)
    - 'is_owner' - 'role'
WHERE email = 'hailonghd21@gmail.com';

UPDATE auth.users
SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb)
    || '{"role":"admin","permissions":[]}'::jsonb,
    raw_user_meta_data = COALESCE(raw_user_meta_data, '{}'::jsonb)
    - 'is_owner' - 'role'
WHERE email = 'warehouse@amelie.com.vn';

UPDATE auth.users
SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb)
    || '{"role":"super_admin","permissions":[]}'::jsonb,
    raw_user_meta_data = COALESCE(raw_user_meta_data, '{}'::jsonb)
    - 'is_owner' - 'role'
WHERE email = 'test@gmail.com';

UPDATE auth.users
SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb)
    || '{"role":"super_admin","permissions":[]}'::jsonb,
    raw_user_meta_data = COALESCE(raw_user_meta_data, '{}'::jsonb)
    - 'is_owner' - 'role'
WHERE email = 'vandon@amelie.com.vn';

-- 2. Bang dem lan thu ma khoi phuc bao tri (dung cho rate-limit o batch sau).
CREATE TABLE IF NOT EXISTS public.maintenance_recovery_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ip text NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  success boolean NOT NULL DEFAULT false
);

-- 3. Kiem tra sau khi chay (bo comment de chay):
-- SELECT email,
--        raw_app_meta_data ->> 'role' AS app_role,
--        raw_app_meta_data -> 'permissions' AS app_permissions,
--        raw_user_meta_data AS user_meta
-- FROM auth.users
-- WHERE email IN ('contact.hotavinh@gmail.com', 'contact@vinhstudio.io.vn',
--                 'hailonghd21@gmail.com', 'warehouse@amelie.com.vn',
--                 'test@gmail.com', 'vandon@amelie.com.vn')
-- ORDER BY email;

-- 4. ROLLBACK (chi dung khi muon quay ve co cu — can Owner tu sua lai sau):
-- UPDATE auth.users
-- SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb) - 'role' - 'permissions',
--     raw_user_meta_data = COALESCE(raw_user_meta_data, '{}'::jsonb)
--     || '{"is_owner": true}'::jsonb
-- WHERE email = 'contact.hotavinh@gmail.com';
-- -- Cac user con lai: khoi phuc role cu vao user_metadata (vi du):
-- -- UPDATE auth.users SET raw_user_meta_data = COALESCE(raw_user_meta_data, '{}'::jsonb)
-- --   || '{"role":"admin"}'::jsonb,
-- --   raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb) - 'role' - 'permissions'
-- -- WHERE email = 'warehouse@amelie.com.vn';
-- -- (Lap lai cho tung email voi role cu tuong ung: super_admin / manager
-- --  truoc day chua co role 'manager' trong user_metadata — 2 tai khoan
-- --  manager truoc day la user/admin tuy theo co cu.)
