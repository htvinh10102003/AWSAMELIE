-- Dot 1+3 Xu ly don hoan (29/12/2026): job composite 'inspect'
-- (lookup + histories song song trong 1 job extension v0.4.8).
-- Chi noi check constraint action; khong doi cot/du lieu cu.
-- Chay TRUOC khi deploy Edge nhanh-return-web ban co inspectOrder
-- (Edge tu bao inspect_unavailable neu chua chay, FE quay ve luong cu).
alter table public.nhanh_extension_jobs
  drop constraint if exists nhanh_extension_jobs_action_check;
alter table public.nhanh_extension_jobs
  add constraint nhanh_extension_jobs_action_check
  check (action in ('loadhandovers','lookup','histories','tick','inspect'));
