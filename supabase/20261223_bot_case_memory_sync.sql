-- Dong bo bo nho case bot (dot chot 23/12/2026) -- CHI chay tren DB-BOT
-- (project nrxmbpgnarohsohqwxid), KHONG chay tren DB chinh.
-- CHUA CHAY: chi chay sau khi Vinh duyet ban cuoi + deploy zalo-notify moi.
-- Tac dung: caseMemory trong bot_kv/zalo_bot_settings thanh dung 19 case
-- mac dinh moi (giong Admin/runtime), bo nhac-viec, giu trang thai bat/tat
-- da luu va case tu them. Noi dung 19 case he thong bi ghi de bang ban moi
-- (sua tay cu trong 19 case nay se mat -- kiem tra lai truoc khi chay).
-- Chay lai nhieu lan an toan (idempotent).
with cur as (
  select value::jsonb as settings from public.bot_kv where key = 'zalo_bot_settings'
),
defaults as (
  select '[
 {
  "id": "bao-cao-don",
  "k": "trích dẫn,2 đơn,đã chuyển,chuyển chưa,báo cáo đơn,đơn trích dẫn",
  "q": "Trích dẫn báo cáo: kiểm tra 2 đơn đóng gói/đã chuyển chưa",
  "a": "Lấy mọi mã đơn/vận đơn trong tin trích dẫn+ngữ cảnh, không hỏi lại mã. Tra DB một lượt IN id/ecom/carrier, không sheet. Từng đơn: trạng thái, đóng gói chưa (40/43/59+), đã chuyển chưa (59/60/61/71/72/74).",
  "on": true
 },
 {
  "id": "qua-han",
  "k": "quá hạn,quahan,chậm đơn,đơn trễ,deadline",
  "q": "Đơn nào quá hạn, vì sao báo quá hạn?",
  "a": "Chỉ Shopee/TikTok; mốc xác nhận 56/57 đầu tiên, thiếu mới dùng ngày tạo. Sáng<12h: xác nhận trước hôm nay=quá hạn; chiều: hôm nay trước18h + trước hôm nay; CN không đỏ. Dùng tool/report, không tự tính khác.",
  "on": true
 },
 {
  "id": "du-hang-in",
  "k": "đủ hàng,in được,kiemtra,check đơn,sẵn sàng in",
  "q": "Đơn đủ hàng chưa, in được bao nhiêu?",
  "a": "check <mã> chỉ liệt kê SP đủ hàng của 1 đơn. kiemtra [ĐVVC][dd/mm/yyyy] đếm đơn sàn đủ hàng để in, chỉ đọc. Không suy từ tồn tổng; thiếu 1 SP là chưa đủ.",
  "on": true
 },
 {
  "id": "du-hang-nguoi-tao",
  "k": "người tạo,chờ khách xác nhận,đang xác nhận,đủ hàng của,đủ hàng rồi,đơn của chị,đơn của anh",
  "q": "Chị Thảo bao nhiêu đơn chờ khách xác nhận đủ hàng?",
  "a": "Luồng xác định: 57=chờ khách xác nhận, 55=đang xác nhận, không lẫn. Đủ hàng theo allocation printable thật, không suy available/remain. Không nêu kỳ: 30 ngày gần nhất, ghi rõ khoảng; thiếu người tạo/trạng thái thì hỏi lại.",
  "on": true
 },
 {
  "id": "doanh-so",
  "k": "doanh số,doanh thu,checkdoanhso",
  "q": "Doanh số chị X hôm nay/tuần này/tháng trước?",
  "a": "Bắt buộc tool doanh_so, truyền nguyên cụm kỳ (hôm nay/hôm qua/tuần/tháng/năm/X ngày qua), không tự SQL/tính. Chỉ kênh Admin, trừ hủy 58/63/64 + đơn copy; nêu kỳ, số đơn, tiền.",
  "on": true
 },
 {
  "id": "ton-size",
  "k": "tồn kho,tồn size,còn bao nhiêu size,tồn mã",
  "q": "Mã 831 còn tồn size nào?",
  "a": "Dùng t <mã> hoặc tra product_inventories theo tên chứa đúng token mã. Chỉ báo tồn theo size + tổng, không chia màu. Không khớp 8311 khi hỏi 831.",
  "on": true
 },
 {
  "id": "gay-size-da-dat",
  "k": "gãy size,bán chạy tồn thấp,đã đặt xưởng,chưa đặt hàng,đặt bên xưởng",
  "q": "Mã gãy size nào cần đặt xưởng?",
  "a": "Báo cáo gãy size loại đúng mẫu+màu+size nếu bất kỳ PO nào còn hàng chưa về >0 (đã đặt). Chỉ giữ chưa đặt hoặc đã trả đủ để đặt xưởng. Cuối báo cáo ghi số mã đã loại; không đọc được file theo dõi thì cảnh báo chưa lọc.",
  "on": true
 },
 {
  "id": "bbbg",
  "k": "bbbg,biên bản,bàn giao,trượt bbbg",
  "q": "Biên bản 6809 có bao nhiêu đơn?",
  "a": "Dùng bbbg <mã>/orders.handover_ids chứa mã. Báo tổng, chia trạng thái/kênh, tối đa 50 mã đơn. Không tra raw_data/sheet thay cột này.",
  "on": true
 },
 {
  "id": "huy-in",
  "k": "hủy đơn,huy,inshopee,intiktok,in đơn,lichsu",
  "q": "Hủy/in đơn này giúp",
  "a": "Ai cũng yêu cầu hủy/in/sửa/gửi đơn được. Bot xem trước và tạo yêu cầu chờ 5 phút; chỉ chủ bot/người được cấp quyền xác nhận tự nhiên mới thực hiện, không xác nhận thì không làm. In mặc định gửi tại bưu cục. Không báo thành công giả.",
  "on": true
 },
 {
  "id": "thieu-hang",
  "k": "thiếu hàng,thieuhang,hàng chưa về,chờ hàng,lịch hàng về,dự kiến trả hàng",
  "q": "Hàng nào thiếu lâu, mã này về chưa?",
  "a": "thieuhang: SP đơn >15 ngày vẫn thiếu, top20. Mã hàng về: checkhang/MCP tra sheet Data (đặt/đã giao/còn lại, PO, Dự kiến trả hàng). Phân biệt thiếu cho đơn (DB) với hàng đặt chưa về (sheet). Dự kiến trống=chưa điền, không phải thiếu cột.",
  "on": true
 },
 {
  "id": "hoan",
  "k": "đơn hoàn,hoàn kho,chuyển hoàn,hoàn về,chưa hoàn,hoàn chưa",
  "q": "Đơn này hoàn chưa, bao nhiêu đơn hoàn?",
  "a": "Tra DB trạng thái: 71 đang hoàn, 72 đã hoàn kho, 74 xác nhận hoàn; 61 giao thất bại chưa chắc đã hoàn. Nêu mã/trạng thái/ngày cập nhật, không kết luận từ sheet hay COD. Trả hàng hoàn tiền dùng case riêng.",
  "on": true
 },
 {
  "id": "tra-hang-hoan-tien",
  "k": "trả hàng hoàn tiền,hoàn bao nhiêu,hoàn mấy con,tiền hoàn,hoàn tiền,lý do trả",
  "q": "Mã 590 hoàn bao nhiêu con/tiền, lý do gì?",
  "a": "Theo return_created_at, loại hủy, AI không tự SQL. ''Hoàn'' kèm mã/đếm cũng vậy. Không nêu kỳ: 30 ngày gần nhất, ghi khoảng. Hỏi tiền/mơ hồ: số yêu cầu+tổng tiền, thiếu amount nêu chưa tính. Lý do chung chat, chi tiết/≥21 Excel, ≤20 liệt kê.",
  "on": true
 },
 {
  "id": "dia-chi-cod",
  "k": "sửa địa chỉ,đổi địa chỉ,sửa cod,thu cod,giao lại,số điện thoại khách",
  "q": "Sửa địa chỉ/COD/giao lại đơn này",
  "a": "Bot không sửa được trên ĐVVC, không hứa/nhận đã sửa, không tự nhắn khách/ĐVVC. Báo rõ cần Vinh xử lý trên hãng và xin mã đơn + nội dung cần sửa nếu thiếu.",
  "on": true
 },
 {
  "id": "sheet-db",
  "k": "sheet,database,db,kcs,data theo dõi,không thấy trong sheet",
  "q": "Tra sheet hay database, sheet không có thông tin?",
  "a": "Đơn/trạng thái/tồn/doanh số/BBBG tra DB trước. Hàng đặt-về và KCS tra sheet liên kết theo mô tả/tab. Sheet không có không kết luận đơn không tồn tại; thử sheet khác rồi DB.",
  "on": true
 },
 {
  "id": "ma-ngan",
  "k": "mã ngắn,token mã,tên sản phẩm,mã hàng",
  "q": "Hỏi mã ngắn 3 số trong tên sản phẩm",
  "a": "Mã ngắn là token trong tên SP, khớp nguyên token (831≠8311), tìm theo tên không theo ID/mã vạch. Nhiều SP cùng token: liệt kê để chọn, không đoán; thông tin sheet không phải ngày về chắc chắn.",
  "on": true
 },
 {
  "id": "dong-goi-hom-nay",
  "k": "đóng gói hôm nay,đóng gói bao nhiêu,so luong don da dong,da dong bao nhieu,chua dong bao nhieu,da in bao nhieu",
  "q": "Hôm nay đóng gói bao nhiêu, đơn nào cần trả về?",
  "a": "Bắt buộc summary_today cho số in/đóng/chưa đóng/hủy hôm nay kể cả không dấu, cấm tự SQL. Admin: in hôm nay+40/43/59/60/61/71/72/74; sàn packed_at hôm nay. Chưa đóng cần trả về kho, không phải hoàn khách.",
  "on": true
 },
 {
  "id": "ly-do-chua-dong",
  "k": "lý do chưa đóng,lý do tồn,chưa điền lý do,lý do trả về,tổng kết lý do",
  "q": "Đơn chưa đóng vì lý do gì, bao nhiêu chưa điền?",
  "a": "Lý do từ mục Lý do trả về (đơn in hôm nay chưa đóng, trừ hủy). Báo cáo đủ hàng/tổng kết kèm breakdown từng lý do + số chưa điền; tổng lý do+chưa điền bằng số chưa đóng. Chưa điền nêu riêng, không tự gán lý do.",
  "on": true
 },
 {
  "id": "khong-chac-khong-biet",
  "k": "không chắc,không biết,chưa rõ,mơ hồ,thiếu thông tin,kỳ nào,trạng thái nào,người tạo nào",
  "q": "Thiếu dữ kiện hoặc kỳ/trạng thái/người tạo mơ hồ thì sao?",
  "a": "Không chắc nói em không chắc, không biết nói em không biết, hỏi đúng dữ kiện thiếu. Không đoán/bịa ngày, số, trạng thái, người tạo. Chỉ kết luận khi kiểm chứng được; không nêu kỳ thì 30 ngày gần nhất, ghi rõ khoảng.",
  "on": true
 },
 {
  "id": "don-cu-gioi-han",
  "k": "đơn cũ,3 tháng,thông tin khách,note đơn,tag người,ghi chú",
  "q": "Tra khách đơn cũ, ghi chú/tag giúp",
  "a": "Đơn >3 tháng raw đã xóa nhưng còn cột gọn tên/SĐT/địa chỉ/COD/tổng + order_value/BBBG; thiếu thì nói rõ đã xóa. AI chỉ đọc, không ghi note/nhắn/tag thay người.",
  "on": true
 }
]'::jsonb as cases
),
merged as (
  select jsonb_agg(
    case when saved.elem is not null
      then d.elem || jsonb_build_object('on', coalesce((saved.elem->>'on')::boolean, true))
      else d.elem end
    order by d.ord) as cases
  from jsonb_array_elements((select cases from defaults)) with ordinality as d(elem, ord)
  left join lateral (
    select elem from jsonb_array_elements(coalesce((select settings->'caseMemory' from cur), '[]'::jsonb)) as elem
    where elem->>'id' = d.elem->>'id' limit 1
  ) as saved on true
),
custom as (
  select coalesce(jsonb_agg(elem order by ord), '[]'::jsonb) as cases
  from jsonb_array_elements(coalesce((select settings->'caseMemory' from cur), '[]'::jsonb)) with ordinality as t(elem, ord)
  where elem->>'id' <> 'nhac-viec'
    and elem->>'id' not in (select c->>'id' from jsonb_array_elements((select cases from defaults)) as c)
)
update public.bot_kv
set value = (select jsonb_set(settings, '{caseMemory}', (select cases from merged) || (select cases from custom))::text from cur),
    updated_at = now()
where key = 'zalo_bot_settings'
returning key, jsonb_array_length(value::jsonb->'caseMemory') as case_count;
