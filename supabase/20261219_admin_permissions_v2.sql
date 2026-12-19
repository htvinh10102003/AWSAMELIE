-- ============================================================================
-- Phan quyen v2 (19/12/2026): 14 quyen moi trong catalog
-- (src/lib/permissions.js + supabase/functions/_shared/permissions.ts):
--   bot.connect, bot.reset_owner, bot.ai_config, bot.ai_keys,
--   bot.permissions, bot.data_sources, bot.reports, bot.reminders,
--   bot.telegram, settings.restock_report, settings.netpost,
--   admin.webhook_view, admin.db_view, users.view
--
-- Mac dinh (trong catalog, khong can migration): bot.* chi cap le theo tai
-- khoan (khong nam trong goi manager), admin.zalo_bot tu nay chi la quyen
-- XEM, users.view + settings.* + admin.db_view nam trong goi admin,
-- admin.webhook_view KHONG mac dinh o goi nao.
--
-- Migration nay chi AUTO-GRANT cap le de giu nguyen quyen dang dung:
--   1. Tai khoan dang co admin.zalo_bot (cap le, chua bi thu hoi)
--      -> cap them ca 9 quyen bot.*.
--   2. Tai khoan dang co admin.action_logs (cap le HOAC qua goi manager,
--      chua bi thu hoi) -> cap them admin.webhook_view.
-- Revoked thang cap: quyen dich nam trong revoked_permissions thi KHONG
-- cap; quyen nguon bi thu hoi thi khong tinh la dang co. Owner bo qua
-- (full catalog san). Chay lai nhieu lan khong trung (idempotent).
-- ============================================================================

update auth.users u
set raw_app_meta_data = jsonb_set(
  coalesce(u.raw_app_meta_data, '{}'::jsonb),
  '{permissions}',
  (
    select coalesce(jsonb_agg(distinct p), '[]'::jsonb)
    from (
      -- quyen cap le hien co
      select jsonb_array_elements_text(
        case when jsonb_typeof(u.raw_app_meta_data -> 'permissions') = 'array'
             then u.raw_app_meta_data -> 'permissions' else '[]'::jsonb end
      ) as p
      union all
      -- 1) admin.zalo_bot -> 9 quyen bot.*
      select g
      from unnest(array[
        'bot.connect', 'bot.reset_owner', 'bot.ai_config', 'bot.ai_keys',
        'bot.permissions', 'bot.data_sources', 'bot.reports',
        'bot.reminders', 'bot.telegram'
      ]) as g
      where (case when jsonb_typeof(u.raw_app_meta_data -> 'permissions') = 'array'
                  then u.raw_app_meta_data -> 'permissions' else '[]'::jsonb end)
              @> '["admin.zalo_bot"]'::jsonb
        and not (case when jsonb_typeof(u.raw_app_meta_data -> 'revoked_permissions') = 'array'
                      then u.raw_app_meta_data -> 'revoked_permissions' else '[]'::jsonb end)
              @> '["admin.zalo_bot"]'::jsonb
        and not (case when jsonb_typeof(u.raw_app_meta_data -> 'revoked_permissions') = 'array'
                      then u.raw_app_meta_data -> 'revoked_permissions' else '[]'::jsonb end)
              @> to_jsonb(array[g])
      union all
      -- 2) admin.action_logs (cap le hoac goi manager) -> admin.webhook_view
      select 'admin.webhook_view'
      where (
              (case when jsonb_typeof(u.raw_app_meta_data -> 'permissions') = 'array'
                    then u.raw_app_meta_data -> 'permissions' else '[]'::jsonb end)
                @> '["admin.action_logs"]'::jsonb
              or u.raw_app_meta_data ->> 'role' = 'manager'
            )
        and not (case when jsonb_typeof(u.raw_app_meta_data -> 'revoked_permissions') = 'array'
                      then u.raw_app_meta_data -> 'revoked_permissions' else '[]'::jsonb end)
              @> '["admin.action_logs"]'::jsonb
        and not (case when jsonb_typeof(u.raw_app_meta_data -> 'revoked_permissions') = 'array'
                      then u.raw_app_meta_data -> 'revoked_permissions' else '[]'::jsonb end)
              @> '["admin.webhook_view"]'::jsonb
    ) all_perms
  )
)
where coalesce(u.raw_app_meta_data ->> 'role', '') <> 'owner'
  and u.email <> 'contact.hotavinh@gmail.com'
  and (
    -- chi dong vao user thuc su duoc cap them (tranh ghi lai ca bang)
    (
      (case when jsonb_typeof(u.raw_app_meta_data -> 'permissions') = 'array'
            then u.raw_app_meta_data -> 'permissions' else '[]'::jsonb end)
        @> '["admin.zalo_bot"]'::jsonb
      and not (case when jsonb_typeof(u.raw_app_meta_data -> 'revoked_permissions') = 'array'
                    then u.raw_app_meta_data -> 'revoked_permissions' else '[]'::jsonb end)
        @> '["admin.zalo_bot"]'::jsonb
    )
    or (
      (
        (case when jsonb_typeof(u.raw_app_meta_data -> 'permissions') = 'array'
              then u.raw_app_meta_data -> 'permissions' else '[]'::jsonb end)
          @> '["admin.action_logs"]'::jsonb
        or u.raw_app_meta_data ->> 'role' = 'manager'
      )
      and not (case when jsonb_typeof(u.raw_app_meta_data -> 'revoked_permissions') = 'array'
                    then u.raw_app_meta_data -> 'revoked_permissions' else '[]'::jsonb end)
        @> '["admin.action_logs"]'::jsonb
      and not (case when jsonb_typeof(u.raw_app_meta_data -> 'revoked_permissions') = 'array'
                    then u.raw_app_meta_data -> 'revoked_permissions' else '[]'::jsonb end)
        @> '["admin.webhook_view"]'::jsonb
    )
  );
