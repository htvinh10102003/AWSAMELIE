// Bo nho case dung chung (dot chot 23/12/2026).
// Admin va runtime dung CHUNG mot danh sach: getBotSettings chuan hoa qua
// normalizeCaseMemory (bo nhac-viec, bo sung case mac dinh con thieu theo
// dung thu tu mac dinh, giu case tu them va trang thai bat/tat da luu),
// nen Admin nhin thay dung 19 case bot dang dung, ke ca tra-hang-hoan-tien
// va khong-chac-khong-biet truoc day bi an trong code.
// Gioi han: toi da 100 case, k<=120, q<=160, a<=240; khi hoi nap toi da
// 3 case khop / 700 ky tu. Moi case mac dinh deu nam trong gioi han de
// luu qua Admin khong bi cat cut vinh vien.

export interface BotCase { id: string; k: string; q: string; a: string; on: boolean }

// Quy tac khong chac/khong biet la prompt co dinh, khong dua vao keyword
// cua case (cau thieu du kien thuong khong chua chu "khong chac" nen case
// khong khop dung luc can). Case khong-chac-khong-biet giu trong Admin lam
// tai lieu hien thi, khong chiem cho top-3 khi khop.
export const UNCERTAINTY_PROMPT_RULE =
  "QUY TẮC KHÔNG ĐOÁN MÒ: cái nào không chắc thì nói rõ \"em không chắc\", không biết thì nói \"em không biết\" và hỏi lại đúng dữ kiện thiếu. Thiếu/mơ hồ kỳ, trạng thái, người tạo, mã đơn/sản phẩm hoặc dữ kiện quyết định thì hỏi lại, tuyệt đối không tự điền ngày/năm/số/trạng thái/người tạo. Chỉ kết luận khi dữ liệu kiểm chứng được; câu dữ liệu không nêu kỳ mới áp dụng mặc định 30 ngày gần nhất, lọc đúng kỳ đó và ghi rõ khoảng ngày.";

export const DEFAULT_CASE_MEMORY: BotCase[] = [
  { id: "bao-cao-don", k: "trích dẫn,2 đơn,đã chuyển,chuyển chưa,báo cáo đơn,đơn trích dẫn", q: "Trích dẫn báo cáo: kiểm tra 2 đơn đóng gói/đã chuyển chưa", a: "Lấy mọi mã đơn/vận đơn trong tin trích dẫn+ngữ cảnh, không hỏi lại mã. Tra DB một lượt IN id/ecom/carrier, không sheet. Từng đơn: trạng thái, đóng gói chưa (40/43/59+), đã chuyển chưa (59/60/61/71/72/74).", on: true },
  { id: "qua-han", k: "quá hạn,quahan,chậm đơn,đơn trễ,deadline", q: "Đơn nào quá hạn, vì sao báo quá hạn?", a: "Chỉ Shopee/TikTok; mốc xác nhận 56/57 đầu tiên, thiếu mới dùng ngày tạo. Sáng<12h: xác nhận trước hôm nay=quá hạn; chiều: hôm nay trước18h + trước hôm nay; CN không đỏ. Dùng tool/report, không tự tính khác.", on: true },
  { id: "du-hang-in", k: "đủ hàng,in được,kiemtra,check đơn,sẵn sàng in", q: "Đơn đủ hàng chưa, in được bao nhiêu?", a: "check <mã> chỉ liệt kê SP đủ hàng của 1 đơn. kiemtra [ĐVVC][dd/mm/yyyy] đếm đơn sàn đủ hàng để in, chỉ đọc. Không suy từ tồn tổng; thiếu 1 SP là chưa đủ.", on: true },
  { id: "du-hang-nguoi-tao", k: "người tạo,chờ khách xác nhận,đang xác nhận,đủ hàng của,đủ hàng rồi,đơn của chị,đơn của anh", q: "Chị Thảo bao nhiêu đơn chờ khách xác nhận đủ hàng?", a: "Luồng xác định: 57=chờ khách xác nhận, 55=đang xác nhận, không lẫn. Đủ hàng theo allocation printable thật, không suy available/remain. Không nêu kỳ: 30 ngày gần nhất, ghi rõ khoảng; thiếu người tạo/trạng thái thì hỏi lại.", on: true },
  { id: "doanh-so", k: "doanh số,doanh thu,checkdoanhso", q: "Doanh số chị X hôm nay/tuần này/tháng trước?", a: "Bắt buộc tool doanh_so, truyền nguyên cụm kỳ (hôm nay/hôm qua/tuần/tháng/năm/X ngày qua), không tự SQL/tính. Chỉ kênh Admin, trừ hủy 58/63/64 + đơn copy; nêu kỳ, số đơn, tiền.", on: true },
  { id: "ton-size", k: "tồn kho,tồn size,còn bao nhiêu size,tồn mã", q: "Mã 831 còn tồn size nào?", a: "Dùng t <mã> hoặc tra product_inventories theo tên chứa đúng token mã. Chỉ báo tồn theo size + tổng, không chia màu. Không khớp 8311 khi hỏi 831.", on: true },
  { id: "gay-size-da-dat", k: "gãy size,bán chạy tồn thấp,đã đặt xưởng,chưa đặt hàng,đặt bên xưởng", q: "Mã gãy size nào cần đặt xưởng?", a: "Báo cáo gãy size loại đúng mẫu+màu+size nếu bất kỳ PO nào còn hàng chưa về >0 (đã đặt). Chỉ giữ chưa đặt hoặc đã trả đủ để đặt xưởng. Cuối báo cáo ghi số mã đã loại; không đọc được file theo dõi thì cảnh báo chưa lọc.", on: true },
  { id: "bbbg", k: "bbbg,biên bản,bàn giao,trượt bbbg", q: "Biên bản 6809 có bao nhiêu đơn?", a: "Dùng bbbg <mã>/orders.handover_ids chứa mã. Báo tổng, chia trạng thái/kênh, tối đa 50 mã đơn. Không tra raw_data/sheet thay cột này.", on: true },
  { id: "huy-in", k: "hủy đơn,huy,inshopee,intiktok,in đơn,lichsu", q: "Hủy/in đơn này giúp", a: "Ai cũng yêu cầu hủy/in/sửa/gửi đơn được. Bot xem trước và tạo yêu cầu chờ 5 phút; chỉ chủ bot/người được cấp quyền xác nhận tự nhiên mới thực hiện, không xác nhận thì không làm. In mặc định gửi tại bưu cục. Không báo thành công giả.", on: true },
  { id: "thieu-hang", k: "thiếu hàng,thieuhang,hàng chưa về,chờ hàng,lịch hàng về,dự kiến trả hàng", q: "Hàng nào thiếu lâu, mã này về chưa?", a: "thieuhang: SP đơn >15 ngày vẫn thiếu, top20. Mã hàng về: checkhang/MCP tra sheet Data (đặt/đã giao/còn lại, PO, Dự kiến trả hàng). Phân biệt thiếu cho đơn (DB) với hàng đặt chưa về (sheet). Dự kiến trống=chưa điền, không phải thiếu cột.", on: true },
  { id: "hoan", k: "đơn hoàn,hoàn kho,chuyển hoàn,hoàn về,chưa hoàn,hoàn chưa", q: "Đơn này hoàn chưa, bao nhiêu đơn hoàn?", a: "Tra DB trạng thái: 71 đang hoàn, 72 đã hoàn kho, 74 xác nhận hoàn; 61 giao thất bại chưa chắc đã hoàn. Nêu mã/trạng thái/ngày cập nhật, không kết luận từ sheet hay COD. Trả hàng hoàn tiền dùng case riêng.", on: true },
  { id: "tra-hang-hoan-tien", k: "trả hàng hoàn tiền,hoàn bao nhiêu,hoàn mấy con,tiền hoàn,hoàn tiền,lý do trả", q: "Mã 590 hoàn bao nhiêu con/tiền, lý do gì?", a: "Theo return_created_at, loại hủy, AI không tự SQL. 'Hoàn' kèm mã/đếm cũng vậy. Không nêu kỳ: 30 ngày gần nhất, ghi khoảng. Hỏi tiền/mơ hồ: số yêu cầu+tổng tiền, thiếu amount nêu chưa tính. Lý do chung chat, chi tiết/≥21 Excel, ≤20 liệt kê.", on: true },
  { id: "dia-chi-cod", k: "sửa địa chỉ,đổi địa chỉ,sửa cod,thu cod,giao lại,số điện thoại khách", q: "Sửa địa chỉ/COD/giao lại đơn này", a: "Bot không sửa được trên ĐVVC, không hứa/nhận đã sửa, không tự nhắn khách/ĐVVC. Báo rõ cần Vinh xử lý trên hãng và xin mã đơn + nội dung cần sửa nếu thiếu.", on: true },
  { id: "sheet-db", k: "sheet,database,db,kcs,data theo dõi,không thấy trong sheet", q: "Tra sheet hay database, sheet không có thông tin?", a: "Đơn/trạng thái/tồn/doanh số/BBBG tra DB trước. Hàng đặt-về và KCS tra sheet liên kết theo mô tả/tab. Sheet không có không kết luận đơn không tồn tại; thử sheet khác rồi DB.", on: true },
  { id: "ma-ngan", k: "mã ngắn,token mã,tên sản phẩm,mã hàng", q: "Hỏi mã ngắn 3 số trong tên sản phẩm", a: "Mã ngắn là token trong tên SP, khớp nguyên token (831≠8311), tìm theo tên không theo ID/mã vạch. Nhiều SP cùng token: liệt kê để chọn, không đoán; thông tin sheet không phải ngày về chắc chắn.", on: true },
  { id: "dong-goi-hom-nay", k: "đóng gói hôm nay,đóng gói bao nhiêu,so luong don da dong,da dong bao nhieu,chua dong bao nhieu,da in bao nhieu", q: "Hôm nay đóng gói bao nhiêu, đơn nào cần trả về?", a: "Bắt buộc summary_today cho số in/đóng/chưa đóng/hủy hôm nay kể cả không dấu, cấm tự SQL. Admin: in hôm nay+40/43/59/60/61/71/72/74; sàn packed_at hôm nay. Chưa đóng cần trả về kho, không phải hoàn khách.", on: true },
  { id: "ly-do-chua-dong", k: "lý do chưa đóng,lý do tồn,chưa điền lý do,lý do trả về,tổng kết lý do", q: "Đơn chưa đóng vì lý do gì, bao nhiêu chưa điền?", a: "Lý do từ mục Lý do trả về (đơn in hôm nay chưa đóng, trừ hủy). Báo cáo đủ hàng/tổng kết kèm breakdown từng lý do + số chưa điền; tổng lý do+chưa điền bằng số chưa đóng. Chưa điền nêu riêng, không tự gán lý do.", on: true },
  { id: "khong-chac-khong-biet", k: "không chắc,không biết,chưa rõ,mơ hồ,thiếu thông tin,kỳ nào,trạng thái nào,người tạo nào", q: "Thiếu dữ kiện hoặc kỳ/trạng thái/người tạo mơ hồ thì sao?", a: "Không chắc nói em không chắc, không biết nói em không biết, hỏi đúng dữ kiện thiếu. Không đoán/bịa ngày, số, trạng thái, người tạo. Chỉ kết luận khi kiểm chứng được; không nêu kỳ thì 30 ngày gần nhất, ghi rõ khoảng.", on: true },
  { id: "don-cu-gioi-han", k: "đơn cũ,3 tháng,thông tin khách,note đơn,tag người,ghi chú", q: "Tra khách đơn cũ, ghi chú/tag giúp", a: "Đơn >3 tháng raw đã xóa nhưng còn cột gọn tên/SĐT/địa chỉ/COD/tổng + order_value/BBBG; thiếu thì nói rõ đã xóa. AI chỉ đọc, không ghi note/nhắn/tag thay người.", on: true },
];

const clean = (x: unknown, n: number) => String(x ?? "").replace(/\s+/g, " ").trim().slice(0, n);

export function sanitizeCaseMemory(v: unknown): BotCase[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: BotCase[] = [];
  for (const c of v.slice(0, 100)) {
    if (!c || typeof c !== "object") continue;
    const a = clean((c as any).a, 240);
    if (!a) continue;
    let id = clean((c as any).id, 40).replace(/[^a-zA-Z0-9_-]/g, "-") || `case-${out.length + 1}`;
    if (id === "nhac-viec") continue; // tinh nang nhac viec da bo han 22/12
    while (seen.has(id)) id = id + "-2";
    seen.add(id);
    out.push({ id, k: clean((c as any).k, 120), q: clean((c as any).q, 160), a, on: (c as any).on !== false });
  }
  return out;
}

// Chuan hoa danh sach da luu thanh danh sach Admin/runtime dung chung:
// - bo nhac-viec, bo cum "(tru nhac viec dung luong)" con sot;
// - case mac dinh con thieu duoc bo sung dung vi tri mac dinh (Admin thay
//   va sua/tat/xoa duoc; xoa xong luu lai se duoc bo sung lai, muon dung
//   thi tat thay vi xoa);
// - noi dung da luu (ke ca da sua tay) va trang thai bat/tat duoc giu;
// - case tu them giu o cuoi danh sach.
export function normalizeCaseMemory(saved: unknown): BotCase[] {
  const list = sanitizeCaseMemory(saved).map((c) =>
    c.id === "don-cu-gioi-han"
      ? { ...c, a: c.a.replace(" (trừ nhắc việc đúng luồng)", "").replace(/\s+\./g, ".") }
      : c
  );
  const byId = new Map(list.map((c) => [c.id, c]));
  const out: BotCase[] = DEFAULT_CASE_MEMORY.map((d) => byId.get(d.id) ?? { ...d });
  for (const c of list) if (!DEFAULT_CASE_MEMORY.some((d) => d.id === c.id)) out.push(c);
  return out.slice(0, 100);
}

const normText = (t: string) =>
  t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();
const haystack = (t: string) => " " + normText(t).replace(/[^a-z0-9]+/g, " ") + " ";

// Khop toi da 3 case: tu khoa trong cau hoi hien tai nang hon ngu canh cu
// (ngu canh chi cong diem phu) de case cu khong chiem cho; hoa diem thi
// thu tu mac dinh quyet dinh, khong phu thuoc thu tu luu trong DB.
// khong-chac-khong-biet khong tham gia khop (da la prompt co dinh).
export function matchedCases(settings: any, question: string, context: string): BotCase[] {
  const qHay = haystack(question);
  const cHay = haystack(context || "");
  const order = new Map(DEFAULT_CASE_MEMORY.map((c, i) => [c.id, i]));
  const scored = (Array.isArray(settings?.caseMemory) ? settings.caseMemory : [])
    .filter((c: any) => c && c.on !== false && String(c.a || "").trim() && c.id !== "khong-chac-khong-biet")
    .map((c: any) => {
      let score = 0;
      for (const kw of String(c.k || "").split(",")) {
        const k = normText(kw.trim()).replace(/[^a-z0-9]+/g, " ").trim();
        if (!k) continue;
        const w = k.includes(" ") ? 2 : 1;
        if (qHay.includes(" " + k + " ")) score += w;
        else if (cHay.includes(" " + k + " ")) score += w / 4;
      }
      // Tin trich dan bao cao co ma don: uu tien case bao-cao-don.
      if (c.id === "bao-cao-don" && /trich dan|tra loi truc tiep/.test(qHay + cHay)) score += 3;
      return { c, score, idx: order.get(c.id) ?? 1000 };
    })
    .filter((x: any) => x.score > 0)
    .sort((a: any, b: any) => b.score - a.score || a.idx - b.idx)
    .slice(0, 3);
  return scored.map((x: any) => x.c);
}

export function relevantCases(settings: any, question: string, context: string): string {
  const scored = matchedCases(settings, question, context);
  if (!scored.length) return "";
  let out = "\nCASE DUNG CHUNG (uu tien ap dung):";
  for (const c of scored) {
    const line = `\n- ${String(c.q || "").slice(0, 160)} => ${String(c.a || "").slice(0, 240)}`;
    if ((out + line).length > 700) continue;
    out += line;
  }
  return out.length > 40 ? out : "";
}
