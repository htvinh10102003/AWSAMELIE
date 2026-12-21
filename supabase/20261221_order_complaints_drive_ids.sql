-- Lưu ID Google Drive của video khiếu nại để xóa đúng file/thư mục theo ID,
-- không tìm theo tên. Chạy migration này TRƯỚC khi deploy frontend upload mới.
alter table public.order_complaints
  add column if not exists packing_video_drive_file_id text,
  add column if not exists return_video_drive_file_id text,
  add column if not exists drive_date_folder_id text,
  add column if not exists drive_return_folder_id text;

create index if not exists idx_order_complaints_drive_return_folder
  on public.order_complaints (drive_return_folder_id)
  where drive_return_folder_id is not null;

comment on column public.order_complaints.packing_video_drive_file_id is 'Google Drive file ID của video đóng gói';
comment on column public.order_complaints.return_video_drive_file_id is 'Google Drive file ID của video bóc hoàn';
comment on column public.order_complaints.drive_date_folder_id is 'Google Drive folder ID thư mục ngày dùng chung, không xóa khi xóa khiếu nại';
comment on column public.order_complaints.drive_return_folder_id is 'Google Drive folder ID thư mục mã vận đơn trả';
