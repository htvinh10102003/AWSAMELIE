-- Cấu hình khung sản phẩm + vị trí kệ trên bill Nhanh A6 và nhãn sàn.
-- X/Y/width/fontSize tính pt từ góc trên-trái trang mẫu.
insert into public.system_configs (key, value)
values (
  'print_location_overlay_config',
  '{"bill":{"x":8,"yTop":190,"width":230,"fontSize":8.5},"shopee":{"x":8,"yTop":218,"width":156,"fontSize":8},"tiktok":{"x":8,"yTop":218,"width":156,"fontSize":8},"lazada":{"x":8,"yTop":218,"width":156,"fontSize":8}}'
)
on conflict (key) do nothing;
