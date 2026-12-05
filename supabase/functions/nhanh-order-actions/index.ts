import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { PDFDocument } from 'https://esm.sh/pdf-lib@1.17.1';
import {
  groupCarrierCounts,
  isCreatedBy,
  matchCarrierName,
  sortPrintOrders,
  untilDateCutoffMs,
} from "./printFilters.ts";

// Proxy cho API v3 của Nhanh.vn dùng trong báo cáo đặc biệt:
// - Lịch sử đơn (order/history): thao tác trên Nhanh + lịch sử hãng VC.
// - Sửa đơn (order/edit): ghi chú, ghi chú nội bộ, trạng thái, nhãn.
// - Danh sách nhãn (order/tags): cache trong bảng nhanh_tags, mới hơn
//   24h thì dùng luôn, cũ hơn thì gọi API rồi ghi đè (theo tài liệu).
// - Chi tiết sản phẩm (product/detail): lấy 1 sản phẩm theo ID.
// - Đơn đã xóa (order/deleted): đồng bộ vào bảng deleted_orders để
//   wms-allocation loại khỏi phân bổ (action syncDeleted, không cần ID đơn).
// - Gửi đơn sàn (ecom/readytoship + ecom/getprintlabel): Shopee/TikTok/
//   Lazada, lấy mã vận đơn sàn + URL nhãn PDF (action ecomReadyToShip).
// - Danh sách gian hàng sàn (ecom/shop): Shopee/TikTok/Lazada, trả
//   tên shop theo ID để hiện tên thay cho ID dài (action shopList).
// - Gửi đơn sang hãng (order/sendcarrier) và hủy đơn (order/cancelcarrier):
//   chạy được 1 đơn hoặc nhiều đơn (mảng orderIds, chạy tuần tự từng
//   đơn). Đơn đã gửi rồi (ERR_ORDER_ALREADY_SENT_CARRIER) thì lấy lại
//   mã vận đơn cũ trong data thay vì tính là lỗi.
//   LƯU Ý 2026-11-03: trước đây gửi/hủy gọi shipment/send và
//   shipment/cancel trên host ship.open.nhanh.vn, nhưng host đó chết
//   DNS (NXDOMAIN từ 2026-11-02, đã xác nhận qua Google + Cloudflare
//   DoH); sample Postman chính thức của Nhanh + docs cho thấy đường
//   sống là 2 API POS trên (pos.open.nhanh.vn). API hủy không có tham
//   số lý do hủy nên lý do chỉ lưu trong log của mình, không đẩy sang
//   Nhanh.
// Token Nhanh lấy từ system_configs (do nhanh-auth ghi khi Vinh cấu
// hình ở Admin), không nằm trong code hay trả về frontend. Chỉ Tài
// khoản Chủ được gọi, TRỪ action 'history' (chỉ đọc) cho mọi tài khoản
// đã đăng nhập dùng — popup chi tiết đơn trên mobile.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const SUPER_OWNER_EMAIL = 'contact.hotavinh@gmail.com';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

// Kênh bán -> appId sàn trên Nhanh (không phải appId của mình):
// 42 Shopee -> 8195, 48 TikTok -> 8855, 41 Lazada -> 8142.
const ECOM_APP_IDS: Record<number, number> = { 42: 8195, 48: 8855, 41: 8142 };

// So sánh chuỗi không rò rỉ thời gian (dùng cho mã bí mật yêu cầu in).
const timingSafeEqual = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

// Gửi 1 đơn sàn qua ecom/readytoship rồi lấy URL nhãn PDF qua
// ecom/getprintlabel — đúng logic của action ecomReadyToShip, tách ra để
// action createPrintRequest tái dùng. Trả về { result, appId } (appId để
// caller ghi log). Nhãn lỗi thì đơn vẫn tính là gửi thành công (đã có mã
// vận đơn), chỉ ghi labelError.
const sendEcomOrder = async (callPos: any, supabaseAdmin: any, nhanhErr: any, orderId: number, pickupType: number) => {
  // Edge chỉ nhận orderIds nên phải tra sale_channel từ bảng orders
  // của mình trước khi gọi Nhanh.
  let appIdForOrder: number | null = null;
  try {
    const { data: orderRow } = await supabaseAdmin
      .from('orders')
      .select('id, sale_channel')
      .eq('id', orderId)
      .maybeSingle();
    if (orderRow) {
      appIdForOrder = ECOM_APP_IDS[Number(orderRow.sale_channel)] ?? null;
    }
  } catch { /* Tra cứu lỗi thì coi như không tìm thấy đơn */ }
  if (!appIdForOrder) {
    return { result: { orderId, ok: false, existed: false, trackingNumber: null, labelUrl: null, labelError: null, error: 'Không tìm thấy đơn trong hệ thống hoặc kênh bán không phải Shopee/TikTok/Lazada.' }, appId: null };
  }
  try {
    const r = await callPos('/ecom/readytoship', { appId: appIdForOrder, orderId: Number(orderId), orderPickupType: pickupType });
    const alreadyHasTracking = r.errorCode === 'ERR_ECOM_ORDER_ALREADY_HAS_TRACKING_NUMBER';
    if (r.code !== 1 && !alreadyHasTracking) {
      return { result: { orderId, ok: false, existed: false, trackingNumber: null, labelUrl: null, labelError: null, error: nhanhErr(r) }, appId: appIdForOrder };
    }
    const existed = alreadyHasTracking;
    const trackingNumber = r.data?.trackingNumber || null;
    // Lấy nhãn PDF. Nhãn lỗi thì đơn vẫn tính là gửi thành công (đã có
    // mã vận đơn), chỉ ghi labelError để giao diện báo lại.
    // LƯU Ý 2026-11-09: lấy nhãn ngay sau readytoship hay bị RACE
    // (Nhanh chưa kịp sinh nhãn) nên thử lại tối đa 3 lần, cách nhau
    // ~3s; lần nào code 1 thì dừng ngay, chỉ giữ lỗi lần cuối.
    let labelUrl: string | null = null;
    let labelError: string | null = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const lr = await callPos('/ecom/getprintlabel', { appId: appIdForOrder, orderId: Number(orderId) });
        if (lr.code === 1) {
          labelUrl = lr.data?.url || null;
          labelError = null;
          break;
        }
        labelError = nhanhErr(lr);
      } catch (e: any) {
        labelError = e?.message || 'Lỗi kết nối tới Nhanh.vn khi lấy nhãn.';
      }
      if (attempt < 3) await new Promise(r => setTimeout(r, 3000));
    }
    return { result: { orderId, ok: true, existed, trackingNumber, labelUrl, labelError, error: null }, appId: appIdForOrder };
  } catch (e: any) {
    return { result: { orderId, ok: false, existed: false, trackingNumber: null, labelUrl: null, labelError: null, error: e?.message || 'Lỗi kết nối tới Nhanh.vn.' }, appId: appIdForOrder };
  }
};

// Gộp nhiều URL nhãn PDF sàn thành 1 file PDF duy nhất — đúng logic của
// action ecomMergeLabels, tách ra để action createPrintRequest tái dùng.
// Tải PDF song song theo cụm 10 URL/lượt, giữ đúng thứ tự; URL nào lỗi
// thì bỏ qua. Ném Error khi đầu vào sai hoặc không tải được nhãn nào.
const mergeLabelPdfs = async (labelUrls: string[]): Promise<Uint8Array> => {
  if (!Array.isArray(labelUrls) || labelUrls.length < 1 || labelUrls.length > 200) {
    throw new Error('labelUrls phải là mảng gồm 1 đến 200 URL nhãn PDF.');
  }
  const hasBad = labelUrls.some((u: unknown) => typeof u !== 'string' || (!u.startsWith('http://') && !u.startsWith('https://')));
  if (hasBad) {
    throw new Error('Mỗi phần tử trong labelUrls phải là chuỗi URL bắt đầu bằng http:// hoặc https://.');
  }
  // Tải trước tất cả PDF (song song 10 URL/lượt), giữ đúng thứ tự.
  const urls = labelUrls as string[];
  const pdfBytesList: (ArrayBuffer | null)[] = new Array(urls.length).fill(null);
  for (let start = 0; start < urls.length; start += 10) {
    const batch = urls.slice(start, start + 10);
    const fetched = await Promise.all(batch.map(async (url) => {
      try {
        const res = await fetch(url);
        if (!res.ok) return null;
        return await res.arrayBuffer();
      } catch { return null; }
    }));
    fetched.forEach((bytes, i) => { pdfBytesList[start + i] = bytes; });
  }
  const merged = await PDFDocument.create();
  let mergedCount = 0;
  for (const bytes of pdfBytesList) {
    if (!bytes) continue;
    try {
      const src = await PDFDocument.load(bytes);
      const pages = await merged.copyPages(src, src.getPageIndices());
      pages.forEach((p) => merged.addPage(p));
      mergedCount++;
    } catch { /* Bỏ qua PDF lỗi, tiếp tục các URL còn lại */ }
  }
  if (mergedCount === 0) {
    throw new Error('Không tải được nhãn PDF nào từ các URL đã cho.');
  }
  return await merged.save();
};

// Kiểm tra tham số kênh + giới hạn cho 2 action yêu cầu in.
// channel: 'shopee' | 'tiktok' | 'both' (mặc định 'both').
// limit: số nguyên dương tùy chọn; null = in tất cả đơn đủ điều kiện.
// carrier: mã ĐVVC (SPX, GHN, JT...) tùy chọn; null = không lọc hãng.
// untilDate: ngày ISO yyyy-mm-dd tùy chọn; null = không lọc ngày tạo
// (có ngày thì chỉ in đơn tạo đến hết 23:59:59 giờ VN ngày đó).
const parseChannelLimit = (payload: any): { channel: string; limit: number | null; carrier: string | null; untilDate: string | null; error?: string } => {
  const rawChannel = typeof payload.channel === 'string' ? payload.channel.trim().toLowerCase() : 'both';
  const channel = rawChannel === '' ? 'both' : rawChannel;
  if (channel !== 'shopee' && channel !== 'tiktok' && channel !== 'both') {
    return { channel: 'both', limit: null, carrier: null, untilDate: null, error: "Kênh in (channel) chỉ nhận 'shopee', 'tiktok' hoặc 'both'." };
  }
  let limit: number | null = null;
  if (payload.limit !== undefined && payload.limit !== null && String(payload.limit).trim() !== '') {
    const n = Number(payload.limit);
    if (!Number.isInteger(n) || n <= 0) {
      return { channel, limit: null, carrier: null, untilDate: null, error: 'Giới hạn số đơn (limit) phải là số nguyên dương. Ví dụ: 50.' };
    }
    limit = n;
  }
  let carrier: string | null = null;
  if (typeof payload.carrier === 'string' && payload.carrier.trim() !== '') {
    const c = payload.carrier.trim().toUpperCase();
    if (!/^[A-Z0-9&+.\-]{1,30}$/.test(c)) {
      return { channel, limit, carrier: null, untilDate: null, error: 'Mã ĐVVC chỉ nhận chữ, số và & + . -. Ví dụ: SPX, GHN.' };
    }
    carrier = c;
  }
  let untilDate: string | null = null;
  if (typeof payload.untilDate === 'string' && payload.untilDate.trim() !== '') {
    const d = payload.untilDate.trim();
    if (untilDateCutoffMs(d) === null) {
      return { channel, limit, carrier, untilDate: null, error: 'Ngày tạo (untilDate) phải dạng yyyy-mm-dd và là ngày thật. Ví dụ: 2026-12-05.' };
    }
    untilDate = d;
  }
  return { channel, limit, carrier, untilDate };
};

// Giới hạn hàng đợi in: tối đa 20 yêu cầu đang chờ cho 1 email nhận.
// Vượt thì từ chối để người ở máy in in bớt rồi hãy tạo thêm.
const PRINT_QUEUE_CAP = 20;

// Luật chọn đơn in (đã chốt): Shopee (kênh 42) trạng thái 56 'Đã xác
// nhận' + TikTok (kênh 48) trạng thái 57 'Chờ khách xác nhận', chỉ đơn
// đủ hàng (nhóm printable của wms-allocation). Gọi wms-allocation để
// tính phân bổ (giống hệt khi mở trang Đối soát) rồi lọc — không tự
// tính lại tồn kho ở đây. LƯU Ý: wms-allocation chỉ xét đơn có trạng
// thái nằm trong print_allowed_statuses (Admin > Lọc & Ưu tiên, mặc
// định '54,55,56,42,40'); nếu 57 chưa có trong đó thì đơn TikTok sẽ
// không bao giờ vào nhóm printable — cả preview lẫn create đều trả
// cảnh báo trong `warnings` khi gặp trường hợp này.
//
// channel: 'shopee' chỉ lấy Shopee, 'tiktok' chỉ lấy TikTok, 'both'
// lấy cả 2. limit: lấy N đơn ĐẦU TIÊN sau khi xếp cũ-trước; null là
// lấy tất cả. Thứ tự "cũ nhất trước": wms-allocation xếp đơn theo
// luật kéo thả của Admin (không chắc là cũ-trước) nên hàm này xếp
// lại theo created_at tăng dần rồi mới cắt limit — đơn nào tạo trước
// thì in trước. counts = số đơn ĐƯỢC CHỌN (sau khi cắt limit),
// eligibleCounts = số đơn đủ điều kiện (trước khi cắt limit).
const selectPrintOrders = async (supabaseAdmin: any, opts?: { channel?: string; limit?: number | null; carrier?: string | null; untilDate?: string | null }) => {
  const channel = opts?.channel || 'both';
  const limit = opts?.limit ?? null;
  const carrier = typeof opts?.carrier === 'string' && opts.carrier.trim() !== '' ? opts.carrier.trim().toUpperCase() : null;
  const untilDate = typeof opts?.untilDate === 'string' && opts.untilDate.trim() !== '' ? opts.untilDate.trim() : null;
  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const allocRes = await fetch(`${supabaseUrl}/functions/v1/wms-allocation`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${serviceKey}`, 'apikey': serviceKey },
    body: JSON.stringify({}),
  });
  if (!allocRes.ok) throw new Error('Không gọi được wms-allocation để tính đơn đủ hàng.');
  const alloc = await allocRes.json().catch(() => ({}));
  const printable: any[] = Array.isArray(alloc.printable) ? alloc.printable : [];
  const inChannel = (o: any) => {
    const ch = String(o.sale_channel);
    const st = String(o.status);
    if (channel === 'shopee') return ch === '42' && st === '56';
    if (channel === 'tiktok') return ch === '48' && st === '57';
    return (ch === '42' && st === '56') || (ch === '48' && st === '57');
  };
  const eligible = printable.filter(inChannel);
  // Lọc chỉ in đơn chưa có mã vận đơn (bật qua bot /setting loc on):
  // đơn đã có carrier_code thì bỏ ra TRƯỚC khi sắp xếp/cắt giới hạn,
  // nên /inshopee 50 khi bật lọc là 50 đơn chưa có mã. Mặc định tắt.
  let filterOn = false;
  let filteredOutCount = 0;
  try {
    const { data: filterCfg } = await supabaseAdmin.from('system_configs').select('value').eq('key', 'telegram_bot_only_no_tracking_code').maybeSingle();
    filterOn = String(filterCfg?.value || '').trim().toLowerCase() === 'true';
  } catch { /* Không đọc được cấu hình thì coi như tắt lọc */ }
  const hasTrackingCode = (o: any) => String(o.carrier_code ?? o.carrierCode ?? '').trim() !== '';
  const withoutCode = filterOn ? eligible.filter((o: any) => !hasTrackingCode(o)) : eligible;
  filteredOutCount = eligible.length - withoutCode.length;
  // Lọc ngày tạo (nếu có): chỉ đơn tạo đến hết 23:59:59 giờ VN ngày đó.
  const cutoffMs = untilDate ? untilDateCutoffMs(untilDate) : null;
  const byDate = cutoffMs === null ? withoutCode : withoutCode.filter((o: any) => isCreatedBy(o, cutoffMs));
  // Lọc ĐVVC (nếu có): khớp mã gõ với tên hãng trong dữ liệu (SPX ->
  // "SPX Express", GHN -> "Giaohangnhanh"...). Liệt kê các hãng đang có
  // để bot gợi ý khi lọc không khớp đơn nào.
  const availableCarriers = carrier ? groupCarrierCounts(byDate) : [];
  const byCarrier = carrier ? byDate.filter((o: any) => matchCarrierName(carrier, o.carrier_name)) : byDate;
  // Xếp Shopee trước, TikTok sau (trong mỗi sàn đơn cũ trước) rồi
  // mới cắt giới hạn — /in 50 mà Shopee có 30 đơn thì lấy hết 30
  // Shopee + 20 TikTok. Nhãn gộp 1 file cũng theo thứ tự này.
  const sorted = sortPrintOrders(byCarrier);
  const selected = limit !== null ? sorted.slice(0, limit) : sorted;
  const countOf = (rows: any[]) => ({
    shopee: rows.filter((o: any) => String(o.sale_channel) === '42').length,
    tiktok: rows.filter((o: any) => String(o.sale_channel) === '48').length,
    total: rows.length,
  });
  const counts = countOf(selected);
  const eligibleCounts = countOf(eligible);
  const warnings: string[] = [];
  try {
    const { data: cfg } = await supabaseAdmin.from('system_configs').select('value').eq('key', 'print_allowed_statuses').maybeSingle();
    const allowedStatuses = String(cfg?.value || '54,55,56,42,40').split(',').map((s: string) => s.trim());
    if (!allowedStatuses.includes('57')) {
      warnings.push('Trạng thái 57 chưa nằm trong print_allowed_statuses (Admin > Lọc & Ưu tiên) nên đơn TikTok Chờ khách xác nhận chưa được tính đủ hàng.');
    }
  } catch { /* Không đọc được cấu hình thì bỏ qua cảnh báo */ }
  return { selected, counts, eligibleCounts, warnings, filteredOutCount, filterOn, carrier, untilDate, availableCarriers };
};

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
      { auth: { persistSession: false } }
    );

    // Đọc action trước để phân luồng xác thực:
    // - createPrintRequest / previewPrintRequest: Muse hoặc bot Telegram
    //   gọi bằng mã bí mật chung (PRINT_REQUEST_SECRET), không có JWT
    //   user — mã chỉ có hiệu lực cho 2 action này, không phải đường
    //   tắt xác thực chung cho các action khác.
    // - Các action còn lại: xác thực owner bằng JWT như trước.
    const payload = await req.json().catch(() => ({}));
    const { action } = payload;
    const isPrintRequestAction = action === 'createPrintRequest' || action === 'previewPrintRequest' || action === 'previewSingleOrder' || action === 'createSinglePrintRequest';
    let user: any = null;
    if (isPrintRequestAction) {
      // Mã bí mật: đọc từ body (bot Telegram gửi kèm) hoặc header
      // Authorization Bearer (Muse gọi qua kho bảo mật) — chỉ 1 trong
      // 2 là đủ. Header Bearer ở đây KHÔNG phải JWT user như các action
      // khác, mà chính là mã bí mật chung.
      const headerSecret = (req.headers.get('Authorization') ?? '').replace('Bearer ', '');
      const secret = typeof payload.secret === 'string' && payload.secret
        ? payload.secret
        : headerSecret;
      const expected = Deno.env.get('PRINT_REQUEST_SECRET') || '';
      if (!expected || !timingSafeEqual(secret, expected)) {
        return json({ success: false, message: 'Sai mã bí mật yêu cầu in.' }, 401);
      }
    } else {
      // Xác thực owner bằng JWT của chính người gọi (như manage-users).
      const token = (req.headers.get('Authorization') ?? '').replace('Bearer ', '');
      const { data: { user: authUser }, error: authError } = await supabaseAdmin.auth.getUser(token);
      if (authError || !authUser) {
        return json({ success: false, message: 'Không thể xác thực phiên đăng nhập!' }, 401);
      }
      user = authUser;
      const isOwner = user.user_metadata?.is_owner === true || user.email === SUPER_OWNER_EMAIL;
      // Đọc action trước để miễn owner-check cho 'history' (chỉ đọc lịch sử).
      if (!isOwner && action !== 'history') {
        return json({ success: false, message: 'Chỉ Tài khoản Chủ mới được dùng thao tác Nhanh.vn.' }, 403);
      }
    }

    // Ghi log thao tac don cho Owner check lai sau (bang admin_action_logs).
    // Best-effort: ghi loi thi bo qua, khong bao gio lam hong thao tac;
    // bang chua co (chua chay migration) thi lan ghi nay tu bo qua.
    const logOrderActions = async (rows: any[]) => {
      if (rows.length === 0) return;
      try {
        await supabaseAdmin.from('admin_action_logs').insert(rows.map((r) => ({
          user_id: user.id,
          user_email: user.email || null,
          ...r,
        })));
      } catch { /* Bo qua loi ghi log */ }
    };

    const orderIds: number[] = Array.isArray(payload.orderIds)
      ? payload.orderIds.map((v: unknown) => parseInt(String(v), 10)).filter((n: number) => !Number.isNaN(n))
      : (payload.orderId ? [parseInt(String(payload.orderId), 10)].filter((n: number) => !Number.isNaN(n)) : []);
    // Riêng tags không cần đơn hàng (chỉ lấy danh sách nhãn để lọc),
    // sendHistory cũng vậy (chỉ đọc 5 dòng gần nhất). productDetail
    // chỉ cần productId, syncDeleted không cần tham số nào — cả hai
    // cũng không mang orderIds nên phải miễn kiểm tra này, nếu không
    // sẽ luôn trả 400 'Thiếu ID đơn hàng.'
    if (action !== 'tags' && action !== 'sendHistory' && action !== 'productDetail' && action !== 'syncDeleted' && action !== 'ecomGetLabel' && action !== 'ecomMergeLabels' && action !== 'shopList' && action !== 'createPrintRequest' && action !== 'previewPrintRequest' && action !== 'previewSingleOrder' && action !== 'createSinglePrintRequest' && orderIds.length === 0) {
      return json({ success: false, message: 'Thiếu ID đơn hàng.' }, 400);
    }

    if (action === 'previewPrintRequest') {
      // Chỉ đếm đơn in, KHÔNG gửi đơn, KHÔNG lấy nhãn, KHÔNG ghi DB —
      // bot Telegram gọi action này để hiện bản tóm tắt trước khi người
      // dùng bấm Xác nhận. Không cần token Nhanh nên đặt trước bước
      // kiểm tra cấu hình Nhanh bên dưới. counts = số đơn sẽ in (sau
      // khi cắt limit), eligibleCounts = số đơn đủ điều kiện.
      const { channel, limit, carrier, untilDate, error: paramErr } = parseChannelLimit(payload);
      if (paramErr) return json({ success: false, message: paramErr }, 400);
      try {
        const { counts, eligibleCounts, warnings, filteredOutCount, filterOn, availableCarriers } = await selectPrintOrders(supabaseAdmin, { channel, limit, carrier, untilDate });
        return json({ success: true, counts, eligibleCounts, channel, limit, carrier, untilDate, availableCarriers, warnings, filteredOutCount, filterOn });
      } catch (e: any) {
        return json({ success: false, message: e?.message || 'Không tính được đơn đủ hàng.' }, 500);
      }
    }

    if (action === 'previewSingleOrder') {
      // Tra 1 đơn theo mã trên Đối soát để bot hiện bản xem trước
      // (đơn sàn: xác nhận gửi + in; đơn admin: hỏi gửi ĐVVC không).
      // Chỉ đọc DB, KHÔNG gửi đơn, KHÔNG ghi DB — đặt trước bước kiểm
      // tra cấu hình Nhanh như previewPrintRequest.
      const orderIdRaw = typeof payload.orderId === 'string' ? payload.orderId.trim() : String(payload.orderId ?? '').trim();
      if (!/^\d+$/.test(orderIdRaw)) {
        return json({ success: false, message: 'Mã đơn không đúng. Ví dụ: /in 898312368' }, 400);
      }
      const wantChannel = typeof payload.channel === 'string' ? payload.channel : 'both';
      let orderRow: any = null;
      try {
        const { data } = await supabaseAdmin
          .from('orders')
          .select('id, sale_channel, status, carrier_code, carrier_name, created_by_name, created_at, ecom_order_id')
          .eq('id', orderIdRaw)
          .maybeSingle();
        orderRow = data || null;
      } catch (e: any) {
        return json({ success: false, message: e?.message || 'Không tra được đơn này.' }, 500);
      }
      if (!orderRow) {
        return json({ success: false, message: `Không tìm thấy đơn ${orderIdRaw}.` }, 400);
      }
      const ch = Number(orderRow.sale_channel);
      const kind = ch === 1 ? 'admin' : (ch === 42 || ch === 48 || ch === 41 ? 'platform' : null);
      if (!kind) {
        return json({ success: false, message: `Đơn ${orderIdRaw} thuộc kênh chưa hỗ trợ in qua bot.` }, 400);
      }
      if (wantChannel === 'shopee' && ch !== 42) {
        return json({ success: false, message: `Đơn ${orderIdRaw} không phải đơn Shopee.` }, 400);
      }
      if (wantChannel === 'tiktok' && ch !== 48) {
        return json({ success: false, message: `Đơn ${orderIdRaw} không phải đơn TikTok.` }, 400);
      }
      return json({
        success: true,
        order: {
          id: String(orderRow.id),
          kind,
          channel: ch,
          status: Number(orderRow.status),
          carrierCode: orderRow.carrier_code || null,
          carrierName: orderRow.carrier_name || null,
          createdBy: orderRow.created_by_name || null,
          createdAt: orderRow.created_at || null,
          ecomOrderId: orderRow.ecom_order_id || null,
        },
      });
    }

    const { data: configs } = await supabaseAdmin
      .from('system_configs')
      .select('key, value')
      .in('key', ['nhanh_app_id', 'nhanh_business_id', 'nhanh_access_token']);
    const configMap: Record<string, string> = {};
    configs?.forEach((c) => { configMap[c.key] = c.value; });
    const accessToken = configMap['nhanh_access_token'];
    const appId = configMap['nhanh_app_id'];
    const bizId = configMap['nhanh_business_id'] || '';

    if (!accessToken || !appId) {
      return json({ success: false, message: 'Chưa cấu hình API Nhanh.vn (thiếu App ID hoặc Access Token). Vào Admin cấu hình lại rồi thử lại.' });
    }

    const parseNhanh = async (res: Response) => {
      const text = await res.text();
      try { return JSON.parse(text); } catch {
        return { code: 0, messages: [`Nhanh.vn trả về dữ liệu không đọc được: ${text.substring(0, 200)}`] };
      }
    };
    const nhanhErr = (r: any) =>
      Array.isArray(r.messages) ? r.messages.join(', ') : (r.messages || r.message || r.errorCode || 'Nhanh.vn từ chối yêu cầu.');

    // Gọi API Nhanh có thử lại khi lỗi mạng/DNS (ví dụ lỗi "failed to
    // lookup address information" của Supabase Edge Runtime): những lỗi
    // này xảy ra trước khi request tới được Nhanh nên thử lại là an
    // toàn, và gửi đơn vốn đã xử lý ERR_ORDER_EXISTED nếu trùng. Chỉ
    // thử lại khi fetch ném lỗi, không thử lại khi Nhanh đã trả lỗi.
    const fetchWithRetry = async (url: string, init: RequestInit, attempts = 3) => {
      let lastError: any = null;
      for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
          return await fetch(url, init);
        } catch (e: any) {
          lastError = e;
          if (attempt < attempts) await new Promise(r => setTimeout(r, 1000 * attempt));
        }
      }
      throw lastError;
    };
    // API POS (order/*): Authorization là token thô, theo đúng tài liệu.
    const callPos = async (path: string, body: unknown) => {
      const res = await fetchWithRetry(`https://pos.open.nhanh.vn/v3.0${path}?appId=${appId}&businessId=${bizId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': accessToken },
        body: JSON.stringify(body),
      });
      return parseNhanh(res);
    };

    if (action === 'history') {
      // Chỉ 1 đơn (popup chi tiết). Lấy cả 2 loại: thao tác trên Nhanh
      // và lịch sử từ hãng vận chuyển.
      const orderId = orderIds[0];
      const [loguser, logcarrier] = await Promise.all([
        callPos('/order/history', { filters: { orderIds: [orderId], type: 'loguser' } }),
        callPos('/order/history', { filters: { orderIds: [orderId], type: 'logcarrier' } }),
      ]);
      if (loguser.code !== 1 && logcarrier.code !== 1) {
        return json({ success: false, message: nhanhErr(loguser.code !== 1 ? loguser : logcarrier) });
      }
      const logs: any[] = [];
      if (loguser.code === 1) (loguser.data || []).forEach((l: any) => logs.push({ ...l, source: 'Nhanh' }));
      if (logcarrier.code === 1) (logcarrier.data || []).forEach((l: any) => logs.push({ ...l, source: 'Hãng vận chuyển' }));
      logs.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      return json({ success: true, data: logs });
    }

    if (action === 'tags') {
      // Cache 24h trong bảng nhanh_tags (tài liệu khuyên cache vì nhãn
      // rất ít thay đổi). Bảng chưa có (chưa chạy migration) thì bỏ qua
      // cache, gọi API trực tiếp.
      let cached: any[] = [];
      try {
        const { data } = await supabaseAdmin
          .from('nhanh_tags')
          .select('tag_id, name, bg_color, text_color, status, updated_at')
          .order('name');
        cached = data || [];
      } catch { cached = []; }
      const newest = cached.reduce((m, r) => Math.max(m, new Date(r.updated_at).getTime() || 0), 0);
      if (cached.length > 0 && Date.now() - newest < 24 * 3600 * 1000) {
        return json({ success: true, data: cached.map((r) => ({ id: r.tag_id, name: r.name, bgColor: r.bg_color, textColor: r.text_color, status: r.status })) });
      }
      const r = await callPos('/order/tags', { filters: {}, paginator: { size: 100 } });
      if (r.code !== 1) {
        if (cached.length > 0) {
          return json({ success: true, stale: true, data: cached.map((x) => ({ id: x.tag_id, name: x.name, bgColor: x.bg_color, textColor: x.text_color, status: x.status })) });
        }
        return json({ success: false, message: nhanhErr(r) });
      }
      const rows = (r.data || []).map((t: any) => ({
        tag_id: String(t.id), name: t.name, bg_color: t.bgColor || null,
        text_color: t.textColor || null, status: t.status ?? null,
        updated_at: new Date().toISOString(),
      }));
      if (rows.length > 0) {
        await supabaseAdmin.from('nhanh_tags').upsert(rows, { onConflict: 'tag_id' }).then(() => {});
      }
      return json({ success: true, data: r.data || [] });
    }

    if (action === 'edit') {
      // Chỉ 1 đơn (popup chi tiết). Tài liệu dặn: chỉ truyền trường cần
      // đổi, truyền rỗng là xóa dữ liệu.
      const info: Record<string, unknown> = { id: orderIds[0] };
      if (typeof payload.description === 'string') info.description = payload.description;
      if (typeof payload.privateDescription === 'string') info.privateDescription = payload.privateDescription;
      if (payload.status) info.status = parseInt(String(payload.status), 10);
      if (Array.isArray(payload.tagIds)) {
        info.tagIds = payload.tagIds.map((n: unknown) => parseInt(String(n), 10)).filter((n: number) => !Number.isNaN(n));
      }
      // Ngay giao/hoan: Nhanh yeu cau ngay khi doi sang Thanh cong (60)
      // hoac Da hoan (72); truong ngay duy nhat trong API sua don la
      // carrier.deliveryDate (yyyy-mm-dd).
      const carrier: Record<string, unknown> = {};
      if (typeof payload.deliveryDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(payload.deliveryDate)) carrier.deliveryDate = payload.deliveryDate;
      if (Object.keys(info).length <= 1 && Object.keys(carrier).length === 0) {
        return json({ success: false, message: 'Chưa nhập thông tin nào cần sửa.' });
      }
      const r = await callPos('/order/edit', Object.keys(carrier).length ? { info, carrier } : { info });
      if (r.code !== 1) return json({ success: false, message: nhanhErr(r) });
      // Chi ghi ten truong da doi, khong ghi noi dung ghi chu vao log.
      await logOrderActions([{
        action: 'edit',
        target_type: 'order',
        target_id: String(orderIds[0]),
        details: { fields: [...Object.keys(info).filter((k) => k !== 'id'), ...(Object.keys(carrier).length ? ['deliveryDate'] : [])], status: info.status ?? null },
        result: 'ok',
      }]);
      return json({ success: true, data: r.data });
    }

    if (action === 'send') {
      // Gửi từng đơn tuần tự sang hãng để lấy mã vận đơn. Lỗi mạng của
      // 1 đơn chỉ ghi vào đơn đó, không làm hỏng cả lô (trước đây fetch
      // ném lỗi là cả lô trả 500).
      const results: any[] = [];
      for (const id of orderIds) {
        try {
          const r = await callPos('/order/sendcarrier', { orderId: id });
          if (r.code === 1) {
            results.push({ id, ok: true, carrierCode: r.data?.carrierCode || null });
          } else if ((r.errorCode === 'ERR_ORDER_ALREADY_SENT_CARRIER' || r.errorCode === 'ERR_ORDER_EXISTED') && r.data?.carrierCode) {
            // Đơn đã gửi rồi: Nhanh trả lại thông tin đơn đã có bên hãng.
            results.push({ id, ok: true, existed: true, carrierCode: r.data.carrierCode });
          } else {
            results.push({ id, ok: false, message: nhanhErr(r) });
          }
        } catch (e: any) {
          results.push({ id, ok: false, message: e?.message || 'Lỗi kết nối tới Nhanh.vn.' });
        }
      }
      const okCount = results.filter((x) => x.ok).length;
      // Ghi lịch sử gửi để gửi xong lỡ load lại trang vẫn mở ra check
      // lại được. Ghi lỗi thì không làm hỏng kết quả gửi; bảng chưa có
      // (chưa chạy migration) thì lần ghi này tự bỏ qua.
      const skippedIds = Array.isArray(payload.skippedIds) ? payload.skippedIds : [];
      try {
        await supabaseAdmin.from('send_history').insert({
          created_by: user.email || null,
          source: typeof payload.source === 'string' ? payload.source : null,
          total_count: orderIds.length,
          ok_count: okCount,
          fail_count: results.length - okCount,
          skipped_count: skippedIds.length,
          items: results,
          skipped_ids: skippedIds,
        });
      } catch { /* Bỏ qua lỗi ghi lịch sử */ }
      // Ghi 1 dòng log cho cả lô (không ghi lẻ từng đơn): chi tiết giữ đủ
      // danh sách mã đơn + kết quả từng đơn để vẫn tra cứu được.
      const sendBatchResult = okCount === results.length ? 'ok' : (okCount === 0 ? 'failed' : 'partial');
      await logOrderActions([{
        action: 'send',
        target_type: 'order',
        target_id: null,
        details: {
          total_count: results.length,
          ok_count: okCount,
          fail_count: results.length - okCount,
          source: typeof payload.source === 'string' ? payload.source : null,
          order_ids: results.map((r) => String(r.id)),
          items: results,
        },
        result: sendBatchResult,
      }]);
      return json({ success: okCount > 0, results, okCount, failCount: results.length - okCount });
    }

    if (action === 'sendHistory') {
      // 5 lần gửi gần nhất cho owner check lại sau khi load lại trang.
      const { data, error } = await supabaseAdmin
        .from('send_history')
        .select('id, created_at, created_by, source, total_count, ok_count, fail_count, skipped_count, items, skipped_ids')
        .order('id', { ascending: false })
        .limit(5);
      if (error) {
        return json({ success: false, message: 'Chưa đọc được lịch sử gửi (có thể chưa chạy migration tạo bảng send_history).' });
      }
      return json({ success: true, data: data || [] });
    }

    if (action === 'cancel') {
      const reason = payload.cancelReason || undefined;
      const results: any[] = [];
      for (const id of orderIds) {
        try {
          // cancelcarrier không có tham số lý do (theo docs); lý do chỉ
          // lưu trong log thao tác của mình (details.reason bên dưới).
          const r = await callPos('/order/cancelcarrier', { orderId: id });
          if (r.code === 1) {
            results.push({ id, ok: true, status: r.data?.status ?? null, statusName: r.data?.statusName || null });
          } else {
            results.push({ id, ok: false, message: nhanhErr(r) });
          }
        } catch (e: any) {
          results.push({ id, ok: false, message: e?.message || 'Lỗi kết nối tới Nhanh.vn.' });
        }
      }
      const okCount = results.filter((x) => x.ok).length;
      await logOrderActions(results.map((r) => ({
        action: 'cancel',
        target_type: 'order',
        target_id: String(r.id),
        details: {
          reason: reason || null,
          status: r.status ?? null,
          message: r.ok ? null : (r.message || null),
        },
        result: r.ok ? 'ok' : 'failed',
      })));
      return json({ success: okCount > 0, results, okCount, failCount: results.length - okCount });
    }

    if (action === 'productDetail') {
      // Chi tiết 1 sản phẩm theo ID (product/detail). Chỉ owner được gọi
      // (đã qua owner gate ở trên) vì giá trả về gồm cả giá nhập/giá vốn
      // (prices.import, prices.avgCost) — thông tin nhạy cảm, không mở
      // cho tài khoản thường.
      const productId = payload.productId;
      if (productId === undefined || productId === null || String(productId).trim() === '') {
        return json({ success: false, message: 'Thiếu ID sản phẩm.' }, 400);
      }
      const r = await callPos('/product/detail', { filters: { id: String(productId) } });
      if (r.code !== 1) return json({ success: false, message: nhanhErr(r) });
      return json({ success: true, data: r.data });
    }

    if (action === 'syncDeleted') {
      // Đồng bộ đơn đã xóa trên Nhanh (order/deleted) vào bảng
      // deleted_orders để wms-allocation loại khỏi phân bổ tồn kho.
      // Quét từ 2025-01-01 00:00 giờ VN (1735664400) tới hiện tại,
      // phân trang cursor (paginator.next echo nguyên vẹn, giống
      // sync-ecom-returns), chặn 200 trang để khỏi lặp vô hạn.
      const createdAtFrom = 1735664400;
      const createdAtTo = Math.floor(Date.now() / 1000);
      const syncedAt = new Date().toISOString();
      let next: any = null;
      let pages = 0;
      let synced = 0;
      do {
        const sentNext = next;
        const body: any = {
          filters: { createdAtFrom, createdAtTo },
          paginator: { size: 50 },
        };
        if (next) body.paginator.next = next;
        const r = await callPos('/order/deleted', body);
        if (r.code !== 1) return json({ success: false, message: nhanhErr(r) });
        const items: any[] = Array.isArray(r.data) ? r.data : [];
        pages++;
        if (items.length > 0) {
          const rows = items
            .filter((it: any) => it && it.id !== undefined && it.id !== null)
            .map((it: any) => ({
              order_id: String(it.id),
              deleted_at: it.createdAt ? new Date(Number(it.createdAt) * 1000).toISOString() : null,
              deleted_by: it.createdById ?? null,
              synced_at: syncedAt,
            }));
          // Upsert theo từng mẻ 100 để tránh payload quá lớn.
          for (let i = 0; i < rows.length; i += 100) {
            const batch = rows.slice(i, i + 100);
            const { error } = await supabaseAdmin.from('deleted_orders').upsert(batch, { onConflict: 'order_id' });
            if (error) {
              const msg = String(error.message || '');
              if (error.code === '42P01' || /does not exist|PGRST205/i.test(msg)) {
                return json({ success: false, message: 'Chưa có bảng deleted_orders. Hãy chạy migration supabase/20261109_deleted_orders.sql trong Supabase SQL Editor rồi thử lại.' }, 500);
              }
              return json({ success: false, message: `Lỗi ghi bảng deleted_orders: ${msg}` }, 500);
            }
          }
          synced += rows.length;
        }
        let rawNext = r.paginator?.next ?? null;
        // Cursor rỗng (object nhưng id null) coi như hết trang.
        if (rawNext && typeof rawNext === 'object' && !rawNext.id) rawNext = null;
        // Cursor trả về giống hệt cursor vừa gửi = không tiến thêm được, dừng để khỏi lặp vô hạn.
        if (rawNext && JSON.stringify(rawNext) === JSON.stringify(sentNext)) rawNext = null;
        next = rawNext;
        if (pages >= 200) {
          console.log(`[syncDeleted] Dừng sau 200 trang (giới hạn an toàn), đã đồng bộ ${synced} đơn.`);
          break;
        }
      } while (next);
      return json({ success: true, synced, pages });
    }

    if (action === 'ecomReadyToShip') {
      // Gửi đơn sàn sang hãng qua ecom/readytoship rồi lấy URL nhãn PDF
      // qua ecom/getprintlabel (nhãn chỉ lấy được sau khi readytoship
      // thành công). Chạy tuần tự từng đơn như action 'send'.
      const pickupType = payload.orderPickupType === undefined || payload.orderPickupType === null
        ? 1
        : parseInt(String(payload.orderPickupType), 10);
      if (pickupType !== 1 && pickupType !== 2) {
        return json({ success: false, message: 'orderPickupType chỉ nhận 1 (hãng tới lấy) hoặc 2 (gửi tại bưu cục).' }, 400);
      }
      const results: any[] = [];
      const appIdByOrder = new Map<number, number | null>();
      // Gửi tuần tự từng đơn như trước đây (giữ nguyên hành vi của
      // action này; luồng gửi song song theo cụm chỉ dùng trong
      // createPrintRequest).
      for (const id of orderIds) {
        const { result, appId } = await sendEcomOrder(callPos, supabaseAdmin, nhanhErr, id, pickupType);
        appIdByOrder.set(id, appId);
        results.push(result);
      }
      const okCount = results.filter((x) => x.ok).length;
      // Ghi 1 dòng lịch sử gửi (cùng bảng send_history với action 'send',
      // schema vừa đủ: items = kết quả từng đơn, skipped_ids rỗng).
      // Ghi lỗi thì không làm hỏng kết quả gửi.
      try {
        await supabaseAdmin.from('send_history').insert({
          created_by: user.email || null,
          source: typeof payload.source === 'string' ? payload.source : 'ecom',
          total_count: orderIds.length,
          ok_count: okCount,
          fail_count: results.length - okCount,
          skipped_count: 0,
          items: results,
          skipped_ids: [],
        });
      } catch { /* Bỏ qua lỗi ghi lịch sử */ }
      // Ghi 1 dòng log cho cả lô (không ghi lẻ từng đơn): chi tiết giữ đủ
      // danh sách mã đơn + kết quả từng đơn để vẫn tra cứu được.
      const ecomBatchResult = okCount === results.length ? 'ok' : (okCount === 0 ? 'failed' : 'partial');
      await logOrderActions([{
        action: 'ecom_send',
        target_type: 'order',
        target_id: null,
        details: {
          total_count: results.length,
          ok_count: okCount,
          fail_count: results.length - okCount,
          pickupType,
          order_ids: results.map((r) => String(r.orderId)),
          items: results.map((r) => ({ ...r, appId: appIdByOrder.get(r.orderId) ?? null })),
        },
        result: ecomBatchResult,
      }]);
      return json({ success: okCount > 0, results, okCount, failCount: results.length - okCount });
    }

    if (action === 'ecomGetLabel') {
      // Kéo lại nhãn PDF sàn cho 1 đơn đã gửi (dùng khi lần lấy nhãn
      // trong ecomReadyToShip bị lỗi RACE). Chỉ 1 đơn: body {orderId}
      // (chấp nhận cả orderIds[0]).
      const orderId = orderIds[0];
      if (!orderId) {
        return json({ success: false, message: 'Thiếu ID đơn hàng.' }, 400);
      }
      let appIdForOrder: number | null = null;
      try {
        const { data: orderRow } = await supabaseAdmin
          .from('orders')
          .select('id, sale_channel')
          .eq('id', orderId)
          .maybeSingle();
        if (orderRow) {
          appIdForOrder = ECOM_APP_IDS[Number(orderRow.sale_channel)] ?? null;
        }
      } catch { /* Tra cứu lỗi thì coi như không tìm thấy đơn */ }
      if (!appIdForOrder) {
        const message = 'Không tìm thấy đơn trong hệ thống hoặc kênh bán không phải Shopee/TikTok/Lazada.';
        await logOrderActions([{
          action: 'ecom_get_label',
          target_type: 'order',
          target_id: String(orderId),
          details: { message },
          result: 'failed',
        }]);
        return json({ success: false, message });
      }
      let labelUrl: string | null = null;
      let message: string | null = null;
      try {
        const lr = await callPos('/ecom/getprintlabel', { appId: appIdForOrder, orderId: Number(orderId) });
        if (lr.code === 1) {
          labelUrl = lr.data?.url || null;
          if (!labelUrl) message = 'Nhanh.vn không trả về URL nhãn.';
        } else {
          message = nhanhErr(lr);
        }
      } catch (e: any) {
        message = e?.message || 'Lỗi kết nối tới Nhanh.vn khi lấy nhãn.';
      }
      if (!labelUrl) {
        await logOrderActions([{
          action: 'ecom_get_label',
          target_type: 'order',
          target_id: String(orderId),
          details: { message },
          result: 'failed',
        }]);
        return json({ success: false, message });
      }
      // Vá dòng send_history ecom gần nhất chứa đơn này: cập nhật
      // labelUrl mới, labelError null cho đúng item đó. Không tìm thấy
      // thì bỏ qua lặng lẽ (không lỗi).
      try {
        const { data: historyRows } = await supabaseAdmin
          .from('send_history')
          .select('id, items')
          .order('id', { ascending: false })
          .limit(5);
        for (const row of historyRows || []) {
          const items: any[] = Array.isArray(row.items) ? row.items : [];
          const idx = items.findIndex((it: any) => it && String(it.orderId) === String(orderId));
          if (idx >= 0) {
            items[idx] = { ...items[idx], labelUrl, labelError: null };
            await supabaseAdmin.from('send_history').update({ items }).eq('id', row.id);
            break;
          }
        }
      } catch { /* Bỏ qua lỗi vá lịch sử */ }
      await logOrderActions([{
        action: 'ecom_get_label',
        target_type: 'order',
        target_id: String(orderId),
        details: { labelUrl },
        result: 'ok',
      }]);
      return json({ success: true, labelUrl });
    }

    if (action === 'ecomMergeLabels') {
      // Gộp nhiều nhãn PDF sàn thành 1 file PDF duy nhất để in 1 lần.
      // Body {labelUrls: string[]} (1..200 URL http(s)). Tải PDF song
      // song theo cụm 10 URL/lượt, giữ đúng thứ tự URL trong file gộp;
      // URL nào fetch lỗi hoặc parse lỗi thì bỏ qua, tiếp tục các URL
      // còn lại; tất cả đều lỗi thì trả 400. Trả về binary PDF, không
      // dùng helper json().
      let pdfBytes: Uint8Array;
      try {
        pdfBytes = await mergeLabelPdfs(payload.labelUrls);
      } catch (e: any) {
        return json({ success: false, message: e?.message || 'Không gộp được nhãn PDF.' }, 400);
      }
      // Giờ VN (UTC+7 cộng tay, KHÔNG dùng Intl timezone).
      // Giờ VN (UTC+7 cộng tay, KHÔNG dùng Intl timezone).
      const now = new Date(Date.now() + 7 * 3600 * 1000);
      const pad = (n: number) => String(n).padStart(2, '0');
      const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}`;
      return new Response(pdfBytes, {
        headers: {
          ...corsHeaders,
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="phieu-gui-san-${stamp}.pdf"`,
        },
      });
    }

    if (action === 'createPrintRequest') {
      // Tạo yêu cầu in đơn sàn từ xa (Muse hoặc bot Telegram gọi bằng mã
      // bí mật PRINT_REQUEST_SECRET, xem đầu file). Luồng:
      // 1. Chọn đơn đủ hàng theo luật đã chốt (Shopee 42/56, TikTok
      //    48/57, theo kênh + giới hạn yêu cầu; xếp Shopee trước rồi
      //    TikTok sau, trong mỗi sàn đơn cũ nhất trước)
      //    qua selectPrintOrders.
      // 2. Gửi từng đơn sang sàn qua ecom/readytoship + lấy nhãn
      //    (tái dùng sendEcomOrder), song song theo cụm 6 đơn/lượt —
      //    cùng cỡ pool với bulk send ở OrderReport (runPool(ids, 6)),
      //    vì gửi tuần tự cả lô lớn sẽ vượt giới hạn thời gian của edge.
      // 3. Gộp nhãn thành PDF (tối đa 200 URL/file; trên 200 đơn thì
      //    tách nhiều file), upload lên bucket Storage 'print-jobs',
      //    tạo liên kết ký hạn 3 ngày.
      // 4. Ghi 1 dòng vào bảng print_requests (HÀNG ĐỢI: yêu cầu mới
      //    XẾP SAU yêu cầu cũ chưa in, không thay thế; tối đa 20 file
      //    đang chờ cho 1 email). Máy in thấy popup khi đăng nhập
      //    đúng email nhận, in lần lượt từ file cũ nhất.
      // Không ghi admin_action_logs ở đây (không có user JWT); lịch sử
      // gửi vẫn ghi vào send_history như ecomReadyToShip.
      const targetEmail = typeof payload.targetEmail === 'string' ? payload.targetEmail.trim() : '';
      if (!targetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
        return json({ success: false, message: 'Thiếu email tài khoản nhận yêu cầu in.' }, 400);
      }
      const { channel, limit, carrier, untilDate, error: paramErr } = parseChannelLimit(payload);
      if (paramErr) return json({ success: false, message: paramErr }, 400);
      const createdBy = typeof payload.createdBy === 'string' && payload.createdBy.trim()
        ? payload.createdBy.trim()
        : `print-request:${targetEmail}`;
      const pickupType = payload.orderPickupType === undefined || payload.orderPickupType === null
        ? 1
        : parseInt(String(payload.orderPickupType), 10);
      if (pickupType !== 1 && pickupType !== 2) {
        return json({ success: false, message: 'orderPickupType chỉ nhận 1 (hãng tới lấy) hoặc 2 (gửi tại bưu cục).' }, 400);
      }

      // 0. Hàng đợi: từ chối khi email này đã có 20 file chờ in.
      try {
        const { count: pendingCount, error: countErr } = await supabaseAdmin
          .from('print_requests')
          .select('id', { count: 'exact', head: true })
          .eq('target_email', targetEmail)
          .eq('status', 'pending');
        if (countErr) throw countErr;
        if ((pendingCount ?? 0) >= PRINT_QUEUE_CAP) {
          return json({ success: false, message: `Đã có ${PRINT_QUEUE_CAP} file chờ in cho email này, in bớt rồi hãy tạo thêm.`, count: 0, orderIds: [], failed: [] }, 400);
        }
      } catch (e: any) {
        return json({ success: false, message: 'Không kiểm tra được hàng đợi in, thử lại sau.', count: 0, orderIds: [], failed: [] }, 500);
      }

      // 1. Chọn đơn.
      let selection: { selected: any[]; counts: { shopee: number; tiktok: number; total: number }; eligibleCounts: { shopee: number; tiktok: number; total: number }; warnings: string[]; filteredOutCount: number; filterOn: boolean; carrier: string | null; untilDate: string | null; availableCarriers: Array<{ name: string; count: number }> };
      try {
        selection = await selectPrintOrders(supabaseAdmin, { channel, limit, carrier, untilDate });
      } catch (e: any) {
        return json({ success: false, message: e?.message || 'Không tính được đơn đủ hàng.' }, 500);
      }
      const { selected, warnings, filteredOutCount, filterOn } = selection;
      if (selected.length === 0) {
        const noOrderMsg = channel === 'shopee'
          ? 'Không có đơn Shopee Đã xác nhận nào đang đủ hàng.'
          : channel === 'tiktok'
          ? 'Không có đơn TikTok Chờ khách xác nhận nào đang đủ hàng.'
          : 'Không có đơn Shopee Đã xác nhận / TikTok Chờ khách xác nhận nào đang đủ hàng.';
        return json({ success: false, message: noOrderMsg, count: 0, orderIds: [], failed: [], warnings });
      }

      // 2. Gửi đơn + lấy nhãn.
      const results: any[] = [];
      for (let start = 0; start < selected.length; start += 6) {
        const chunk = selected.slice(start, start + 6);
        const sent = await Promise.all(chunk.map((o: any) => sendEcomOrder(callPos, supabaseAdmin, nhanhErr, Number(o.id), pickupType)));
        sent.forEach(({ result }) => {
          results.push(result);
        });
      }
      const sentOk = results.filter((r) => r.ok);
      const failed = results.filter((r) => !r.ok).map((r) => ({ orderId: r.orderId, error: r.error || null }));
      const sentIds = new Set(sentOk.map((r) => Number(r.orderId)));
      const sentOrders = selected.filter((o: any) => sentIds.has(Number(o.id)));
      const shopeeCount = sentOrders.filter((o: any) => String(o.sale_channel) === '42').length;
      const tiktokCount = sentOrders.filter((o: any) => String(o.sale_channel) === '48').length;
      // Ghi 1 dòng lịch sử gửi (cùng bảng send_history với ecomReadyToShip).
      try {
        await supabaseAdmin.from('send_history').insert({
          created_by: createdBy,
          source: 'print-request',
          total_count: results.length,
          ok_count: sentOk.length,
          fail_count: failed.length,
          skipped_count: 0,
          items: results,
          skipped_ids: [],
        });
      } catch { /* Bỏ qua lỗi ghi lịch sử */ }
      const labelUrls: string[] = sentOk.map((r) => r.labelUrl).filter((u: unknown): u is string => typeof u === 'string' && !!u);
      if (labelUrls.length === 0) {
        return json({ success: false, message: 'Đã gửi đơn nhưng không lấy được nhãn PDF nào.', count: 0, orderIds: [], failed, warnings });
      }

      // 3. Gộp nhãn + upload Storage + tạo liên kết ký hạn 3 ngày.
      const requestId = crypto.randomUUID();
      const now = new Date();
      const createdAt = now.toISOString();
      const expiresAt = new Date(now.getTime() + 3 * 24 * 3600 * 1000).toISOString();
      const printUrls: string[] = [];
      for (let ci = 0; ci * 200 < labelUrls.length; ci++) {
        const urls = labelUrls.slice(ci * 200, ci * 200 + 200);
        let pdfBytes: Uint8Array;
        try {
          pdfBytes = await mergeLabelPdfs(urls);
        } catch (e: any) {
          return json({ success: false, message: e?.message || 'Không gộp được nhãn PDF.', count: 0, orderIds: [], failed, warnings }, 500);
        }
        const path = `print-requests/${requestId}-${ci + 1}.pdf`;
        const { error: uploadErr } = await supabaseAdmin.storage.from('print-jobs').upload(path, pdfBytes, { contentType: 'application/pdf', upsert: false });
        if (uploadErr) {
          return json({ success: false, message: `Không tải được file nhãn lên kho in: ${uploadErr.message}`, count: 0, orderIds: [], failed, warnings }, 500);
        }
        const { data: signed, error: signErr } = await supabaseAdmin.storage.from('print-jobs').createSignedUrl(path, 3 * 24 * 3600);
        if (signErr || !signed?.signedUrl) {
          return json({ success: false, message: 'Không tạo được liên kết in có hạn cho file nhãn.', count: 0, orderIds: [], failed, warnings }, 500);
        }
        printUrls.push(signed.signedUrl);
      }

      // 4. Ghi yêu cầu in vào HÀNG ĐỢI (bảng print_requests, file PDF ở
      // Storage, DB chỉ lưu link + thông tin). Yêu cầu mới xếp sau các
      // yêu cầu cũ chưa in, không thay thế chúng.
      const orderIds = sentOk.map((r) => Number(r.orderId));
      const reqRow = {
        id: requestId,
        target_email: targetEmail,
        order_ids: orderIds,
        print_url: printUrls[0],
        print_urls: printUrls,
        count: orderIds.length,
        shopee_count: shopeeCount,
        tiktok_count: tiktokCount,
        channel,
        created_by: createdBy,
        created_at: createdAt,
        expires_at: expiresAt,
        status: 'pending',
      };
      const { error: insertErr } = await supabaseAdmin.from('print_requests').insert(reqRow);
      if (insertErr) {
        return json({ success: false, message: `Không ghi được yêu cầu in vào hàng đợi: ${insertErr.message}`, count: 0, orderIds: [], failed, warnings }, 500);
      }
      return json({ success: true, requestId, count: orderIds.length, shopeeCount, tiktokCount, channel, carrier, untilDate, orderIds, failed, printUrl: printUrls[0], printUrls, warnings, filteredOutCount, filterOn });
    }

    if (action === 'createSinglePrintRequest') {
      // In đúng 1 đơn theo mã (bot /in <mã đơn> gọi bằng mã bí mật).
      // - Đơn sàn: gửi sang sàn qua sendEcomOrder (đơn đã gửi rồi thì
      //   Nhanh trả mã cũ + vẫn lấy được nhãn, không gửi trùng), lấy
      //   nhãn PDF, upload lên bucket 'print-jobs', ghi hàng đợi in.
      // - Đơn admin: nếu sendToCarrier=true thì gửi sang ĐVVC qua
      //   /order/sendcarrier (đã gửi rồi thì Nhanh trả lại mã cũ);
      //   sau đó tạo yêu cầu in qua Nhanh.vn khổ K80 (link trang in
      //   pickup của Nhanh, đúng nút "Khổ K80" mục "IN QUA NHANH.VN"
      //   trên web — không phải bill tự vẽ /in-bill).
      const targetEmail = typeof payload.targetEmail === 'string' ? payload.targetEmail.trim() : '';
      if (!targetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
        return json({ success: false, message: 'Thiếu email tài khoản nhận yêu cầu in.' }, 400);
      }
      const orderIdRaw = typeof payload.orderId === 'string' ? payload.orderId.trim() : String(payload.orderId ?? '').trim();
      if (!/^\d+$/.test(orderIdRaw)) {
        return json({ success: false, message: 'Mã đơn không đúng. Ví dụ: /in 898312368' }, 400);
      }
      const createdBy = typeof payload.createdBy === 'string' && payload.createdBy.trim()
        ? payload.createdBy.trim()
        : `print-request:${targetEmail}`;
      const pickupType = payload.orderPickupType === undefined || payload.orderPickupType === null
        ? 1
        : parseInt(String(payload.orderPickupType), 10);
      if (pickupType !== 1 && pickupType !== 2) {
        return json({ success: false, message: 'orderPickupType chỉ nhận 1 (hãng tới lấy) hoặc 2 (gửi tại bưu cục).' }, 400);
      }
      const sendToCarrier = payload.sendToCarrier === true ? true : payload.sendToCarrier === false ? false : null;

      // Tra đơn (kiểm tra lại ở đây để lần bấm nút dùng đúng trạng
      // thái mới nhất, không tin hẳn bản xem trước).
      let orderRow: any = null;
      try {
        const { data } = await supabaseAdmin
          .from('orders')
          .select('id, sale_channel, status, carrier_code, carrier_name')
          .eq('id', orderIdRaw)
          .maybeSingle();
        orderRow = data || null;
      } catch (e: any) {
        return json({ success: false, message: e?.message || 'Không tra được đơn này.' }, 500);
      }
      if (!orderRow) {
        return json({ success: false, message: `Không tìm thấy đơn ${orderIdRaw}.` }, 400);
      }
      const ch = Number(orderRow.sale_channel);
      const kind = ch === 1 ? 'admin' : (ch === 42 || ch === 48 || ch === 41 ? 'platform' : null);
      if (!kind) {
        return json({ success: false, message: `Đơn ${orderIdRaw} thuộc kênh chưa hỗ trợ in qua bot.` }, 400);
      }

      // Hàng đợi: từ chối khi email này đã có 20 file chờ in.
      try {
        const { count: pendingCount, error: countErr } = await supabaseAdmin
          .from('print_requests')
          .select('id', { count: 'exact', head: true })
          .eq('target_email', targetEmail)
          .eq('status', 'pending');
        if (countErr) throw countErr;
        if ((pendingCount ?? 0) >= PRINT_QUEUE_CAP) {
          return json({ success: false, message: `Đã có ${PRINT_QUEUE_CAP} file chờ in cho email này, in bớt rồi hãy tạo thêm.`, count: 0, orderIds: [], failed: [] }, 400);
        }
      } catch (e: any) {
        return json({ success: false, message: 'Không kiểm tra được hàng đợi in, thử lại sau.', count: 0, orderIds: [], failed: [] }, 500);
      }

      const requestId = crypto.randomUUID();
      const now = new Date();
      const createdAt = now.toISOString();

      if (kind === 'platform') {
        const { result } = await sendEcomOrder(callPos, supabaseAdmin, nhanhErr, Number(orderIdRaw), pickupType);
        if (!result.ok) {
          return json({ success: false, message: result.error || 'Không gửi được đơn sang sàn.', count: 0, orderIds: [], failed: [{ orderId: Number(orderIdRaw), error: result.error || null }] }, 400);
        }
        // Ghi 1 dòng lịch sử gửi (cùng bảng send_history với in loạt).
        try {
          await supabaseAdmin.from('send_history').insert({
            created_by: createdBy,
            source: 'print-request',
            total_count: 1,
            ok_count: 1,
            fail_count: 0,
            skipped_count: 0,
            items: [result],
            skipped_ids: [],
          });
        } catch { /* Bỏ qua lỗi ghi lịch sử */ }
        const labelUrl = typeof result.labelUrl === 'string' && result.labelUrl ? result.labelUrl : null;
        if (!labelUrl) {
          return json({ success: false, message: 'Đã gửi đơn nhưng không lấy được nhãn PDF.', count: 0, orderIds: [], failed: [] }, 400);
        }
        let pdfBytes: Uint8Array;
        try {
          pdfBytes = await mergeLabelPdfs([labelUrl]);
        } catch (e: any) {
          return json({ success: false, message: e?.message || 'Không tải được nhãn PDF.', count: 0, orderIds: [], failed: [] }, 500);
        }
        const path = `print-requests/${requestId}-1.pdf`;
        const { error: uploadErr } = await supabaseAdmin.storage.from('print-jobs').upload(path, pdfBytes, { contentType: 'application/pdf', upsert: false });
        if (uploadErr) {
          return json({ success: false, message: `Không tải được file nhãn lên kho in: ${uploadErr.message}`, count: 0, orderIds: [], failed: [] }, 500);
        }
        const expiresAt = new Date(now.getTime() + 3 * 24 * 3600 * 1000).toISOString();
        const { data: signed, error: signErr } = await supabaseAdmin.storage.from('print-jobs').createSignedUrl(path, 3 * 24 * 3600);
        if (signErr || !signed?.signedUrl) {
          return json({ success: false, message: 'Không tạo được liên kết in có hạn cho file nhãn.', count: 0, orderIds: [], failed: [] }, 500);
        }
        const channelName = ch === 42 ? 'shopee' : ch === 48 ? 'tiktok' : 'lazada';
        const reqRow = {
          id: requestId,
          target_email: targetEmail,
          order_ids: [Number(orderIdRaw)],
          print_url: signed.signedUrl,
          print_urls: [signed.signedUrl],
          count: 1,
          shopee_count: ch === 42 ? 1 : 0,
          tiktok_count: ch === 48 ? 1 : 0,
          channel: channelName,
          created_by: createdBy,
          created_at: createdAt,
          expires_at: expiresAt,
          status: 'pending',
        };
        const { error: insertErr } = await supabaseAdmin.from('print_requests').insert(reqRow);
        if (insertErr) {
          return json({ success: false, message: `Không ghi được yêu cầu in vào hàng đợi: ${insertErr.message}`, count: 0, orderIds: [], failed: [] }, 500);
        }
        return json({ success: true, requestId, orderId: orderIdRaw, kind: 'platform', channel: channelName, count: 1, shopeeCount: ch === 42 ? 1 : 0, tiktokCount: ch === 48 ? 1 : 0, carrierCode: result.trackingNumber || null, orderIds: [Number(orderIdRaw)], failed: [], printUrl: signed.signedUrl, printUrls: [signed.signedUrl] });
      }

      // Đơn admin: gửi sang ĐVVC nếu người dùng chọn Có.
      let carrierCode: string | null = orderRow.carrier_code || null;
      if (sendToCarrier === true) {
        let r: any = null;
        try {
          r = await callPos('/order/sendcarrier', { orderId: Number(orderIdRaw) });
        } catch (e: any) {
          return json({ success: false, message: e?.message || 'Lỗi kết nối tới Nhanh.vn khi gửi đơn sang ĐVVC.', count: 0, orderIds: [], failed: [] }, 500);
        }
        if (r.code === 1) {
          carrierCode = r.data?.carrierCode || carrierCode;
        } else if ((r.errorCode === 'ERR_ORDER_ALREADY_SENT_CARRIER' || r.errorCode === 'ERR_ORDER_EXISTED') && r.data?.carrierCode) {
          carrierCode = r.data.carrierCode;
        } else {
          return json({ success: false, message: nhanhErr(r), count: 0, orderIds: [], failed: [{ orderId: Number(orderIdRaw), error: nhanhErr(r) }] }, 400);
        }
        try {
          await supabaseAdmin.from('send_history').insert({
            created_by: createdBy,
            source: 'print-request',
            total_count: 1,
            ok_count: 1,
            fail_count: 0,
            skipped_count: 0,
            items: [{ orderId: Number(orderIdRaw), ok: true, carrierCode }],
            skipped_ids: [],
          });
        } catch { /* Bỏ qua lỗi ghi lịch sử */ }
      }
      // Yêu cầu in qua Nhanh.vn khổ K80: link trang in pickup của
      // Nhanh (đúng nút "Khổ K80" mục "IN QUA NHANH.VN" trên web —
      // KHÔNG phải bill tự vẽ /in-bill). Trang Nhanh vẽ trực tiếp từ
      // Nhanh nên không hết hạn — expires_at null. Lưu ý: máy in cần
      // đăng nhập sẵn Nhanh POS trên trình duyệt thì trang mới mở được.
      if (!bizId) {
        return json({ success: false, message: 'Chưa cấu hình Business ID Nhanh.vn, không tạo được link in qua Nhanh.', count: 0, orderIds: [], failed: [] }, 400);
      }
      const nhanhPrintUrl = `https://pos.nhanh.vn/order/manage/pickup?storeId=${bizId}&businessId=${bizId}&ids=${orderIdRaw}&emptyLayout=true&printDialogMode=manual&format=print&typePrint=k80`;
      const reqRow = {
        id: requestId,
        target_email: targetEmail,
        order_ids: [Number(orderIdRaw)],
        print_url: nhanhPrintUrl,
        print_urls: [nhanhPrintUrl],
        count: 1,
        shopee_count: 0,
        tiktok_count: 0,
        channel: 'admin',
        created_by: createdBy,
        created_at: createdAt,
        expires_at: null,
        status: 'pending',
      };
      const { error: insertErr } = await supabaseAdmin.from('print_requests').insert(reqRow);
      if (insertErr) {
        return json({ success: false, message: `Không ghi được yêu cầu in vào hàng đợi: ${insertErr.message}`, count: 0, orderIds: [], failed: [] }, 500);
      }
      return json({ success: true, requestId, orderId: orderIdRaw, kind: 'admin', channel: 'admin', count: 1, shopeeCount: 0, tiktokCount: 0, carrierCode, sentToCarrier: sendToCarrier === true, orderIds: [Number(orderIdRaw)], failed: [], printUrl: nhanhPrintUrl, printUrls: [nhanhPrintUrl] });
    }

    if (action === 'shopList') {
      // Danh sách gian hàng sàn TMĐT (docs ecom/shop): Shopee 8195,
      // TikTok 8855, Lazada 8142. Trả về [{ id, name, appId }] để
      // frontend hiện tên shop thay cho ID dài. Lật trang theo
      // paginator.next (size 50/trang, tối đa 10 trang/sàn).
      const ECOM_APP_IDS = [8195, 8855, 8142];
      const shops: any[] = [];
      for (const platformAppId of ECOM_APP_IDS) {
        let next: any = null;
        for (let page = 0; page < 10; page++) {
          const body: any = { filters: { appIds: [platformAppId] }, paginator: { size: 50 } };
          if (next !== null && next !== undefined && next !== '') body.paginator.next = next;
          const r = await callPos('/ecom/shop', body);
          if (r.code !== 1) {
            return json({ success: false, message: nhanhErr(r) });
          }
          (r.data || []).forEach((s: any) => {
            if (s?.shop?.id) shops.push({ id: String(s.shop.id), name: s.shop.name || '', appId: s.appId ?? platformAppId });
          });
          const rawNext = r.paginator?.next ?? null;
          next = rawNext && typeof rawNext === 'object' ? (rawNext.id ?? null) : rawNext;
          if (next === null || next === undefined || next === '') break;
        }
      }
      return json({ success: true, shops });
    }

    return json({ success: false, message: 'Thao tác không hợp lệ.' }, 400);
  } catch (error: any) {
    console.error('Lỗi nhanh-order-actions:', error.message);
    return json({ success: false, message: error.message }, 500);
  }
});
