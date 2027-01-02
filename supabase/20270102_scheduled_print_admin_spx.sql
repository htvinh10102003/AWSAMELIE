-- Lịch in đơn Admin SPX không ghi chú (02/01/2027).
-- CHẠY TRÊN DB-BOT (nơi bảng scheduled_commands đang hoạt động).
-- Chạy cả trên DB chính nếu bảng còn ở đó, để đường fallback/rollback
-- không bị chặn constraint. Chỉ nới ràng buộc command để thêm lệnh
-- print_admin_spx_no_note; không đổi dữ liệu lịch cũ.
alter table public.scheduled_commands
  drop constraint if exists scheduled_commands_command_check;
alter table public.scheduled_commands
  add constraint scheduled_commands_command_check
  check (command in (
    'print_all','print_shopee','print_tiktok','print_admin_spx_no_note',
    'check_printable','report_overdue','report_stale','report_summary',
    'report_tonthang'
  ));
