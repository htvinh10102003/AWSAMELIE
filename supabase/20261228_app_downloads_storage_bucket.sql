-- Bucket public rieng de phat hanh APK WMS Android.
-- Chi chua file cai dat theo version, khong chua du lieu kho.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'app-downloads',
  'app-downloads',
  true,
  5242880,
  array['application/vnd.android.package-archive', 'application/zip', 'application/x-zip-compressed']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;
