-- Nhan dien anh san pham: schema cho project Supabase RIENG (tach khoi
-- project WMS chinh de khong ton dung luong database 500MB cua WMS).
-- CHI TAO, KHONG CHAY TU DONG — chay file nay 1 lan trong project
-- Supabase moi: Dashboard > SQL Editor > dan toan bo > Run.
-- Sau do lay Project URL + service_role key cua project moi dien vao
-- Admin > Bot > Nguon du lieu > Nhan dien anh san pham.
--
-- Thiet ke:
--  - 1 dong = 1 san pham Nhanh (product_id la khoa chinh, dong bo lai
--    thi upsert de len, khong trung).
--  - image_url: anh dai dien; image_urls: mang URL anh (jsonb).
--  - features: dac trung anh (jsonb, vd mau sac/kieu dang/chat lieu do
--    AI trich xuat); feature_text: ban text gop de AI doc/so khop nhanh.
--  - Bao mat: RLS bat, KHONG tao policy nao cho anon/authenticated nen
--    chi service_role (bot o server) doc/ghi duoc. service_role key
--    khong bao gio dua ra trinh duyet.
--  - Bucket Storage `product-images` public de AI/bot tai anh qua URL
--    truc tiep; ghi/xoa van chi service_role (khong co policy ghi).

create table if not exists public.product_images (
  product_id   text primary key,
  product_code text,
  product_name text,
  brand        text,
  image_url    text,
  image_urls   jsonb not null default '[]'::jsonb,
  features     jsonb not null default '{}'::jsonb,
  feature_text text,
  updated_at   timestamptz not null default now()
);

create index if not exists product_images_product_code_idx
  on public.product_images (product_code);
create index if not exists product_images_brand_idx
  on public.product_images (brand);
create index if not exists product_images_updated_at_idx
  on public.product_images (updated_at desc);
create index if not exists product_images_features_gin_idx
  on public.product_images using gin (features);

-- RLS bat + khong policy = chi service_role truy cap duoc (service_role
-- bo qua RLS). Thu hoi quyen mac dinh cua anon/authenticated cho chac.
alter table public.product_images enable row level security;
revoke all on table public.product_images from anon, authenticated;
grant all on table public.product_images to service_role;

-- Bucket chua anh san pham (public doc, ghi chi service_role).
insert into storage.buckets (id, name, public)
values ('product-images', 'product-images', true)
on conflict (id) do nothing;

-- Vector anh: bot luu embedding (gemini-embedding-2, 256 chieu) vao
-- features.embedding (jsonb) va tinh cosine trong edge function, khong
-- can pgvector. Neu sau nay muon pgvector: create extension vector;
-- alter table public.product_images add column embedding vector(256);
