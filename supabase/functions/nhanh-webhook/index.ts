import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? ''

// Doc 1 secret tu bang system_secrets (RLS chi Owner) bang service-role
// client (bypass RLS). Tra ve '' khi bang chua co dong / chua chay
// migration / loi — de caller roi xuong Edge Secret du phong. KHONG bao
// gio log gia tri tra ve.
async function getSystemSecret(sb: any, key: string): Promise<string> {
  try {
    const { data, error } = await sb.from('system_secrets').select('value').eq('key', key).maybeSingle()
    if (error || !data?.value) return ''
    return String(data.value).trim()
  } catch {
    return ''
  }
}

serve(async (req) => {
  if (req.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 })
  }

  try {
    const payload = await req.json().catch(() => null);
    if (!payload) {
      return new Response(JSON.stringify({ error: "Payload trống hoặc sai định dạng" }), { status: 400 });
    }

    const { event, data } = payload;

    if (event === 'verify') {
      return new Response(JSON.stringify({ success: true }), { status: 200 })
    }

    const supabase = createClient(supabaseUrl, supabaseAnonKey)

    // --------------------------------------------
    // KIỂM TRA VERIFY TOKEN (fail CLOSED — Batch 2+3, 2026-12-07)
    // Nhanh gửi token ở header Authorization; bản cũ gửi trong body
    // với key webhooksVerifyToken. Token đọc từ bảng system_secrets
    // (RLS chỉ Owner, sửa trên web Admin) TRƯỚC — Edge Secret
    // NHANH_WEBHOOK_VERIFY_TOKEN chỉ là dự phòng khi bảng chưa có giá
    // trị. Chưa cài secret ở cả 2 chỗ (trống/thiếu) thì TỪ CHỐI TẤT CẢ
    // sự kiện với 401 — trừ event 'verify' (bắt tay đăng ký URL nên
    // không kiểm tra). Trước đây fail open khi chưa cấu hình (sự cố
    // 2026-11-04: webhook lỗi mà vẫn trả 200 nên mất dữ liệu lặng lẽ
    // — nhưng fail open cũng cho phép bất kỳ ai cũng đẩy đơn/tồn giả
    // vào DB, nên giờ đóng lại).
    // --------------------------------------------
    if (event !== 'verify') {
      const supabaseService = createClient(supabaseUrl, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '')
      const dbToken = await getSystemSecret(supabaseService, 'nhanh_webhook_verify_token')
      const storedToken = (dbToken || Deno.env.get('NHANH_WEBHOOK_VERIFY_TOKEN') || '').trim() || null;
      if (!storedToken) {
        console.error(`❌ Webhook ${event}: chưa cài NHANH_WEBHOOK_VERIFY_TOKEN — từ chối.`);
        return new Response(JSON.stringify({ error: 'Chưa cấu hình verify token cho webhook.' }), { status: 401 });
      }
      const headerToken = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
      const bodyToken = typeof (payload as any)?.webhooksVerifyToken === 'string' ? (payload as any).webhooksVerifyToken : '';
      const gotToken = headerToken || bodyToken;
      if (!gotToken || gotToken !== storedToken) {
        console.error(`❌ Webhook ${event}: sai verify token.`);
        return new Response(JSON.stringify({ error: 'Verify token không đúng.' }), { status: 401 });
      }
    }

    // ============================================
    // HỘP THƯ: đơn hàng + sản phẩm lưu nguyên payload rồi worker xử lý
    // dần (13/12/2026) — Nhanh bắn loạt cũng không miss trạng thái/mã
    // vận đơn. Lưu thất bại thì trả 500 để Nhanh còn cơ hội gửi lại,
    // không trả 200 lặng lẽ như trước.
    // ============================================
    if (event === 'orderAdd' || event === 'orderUpdate' || event === 'productAdd' || event === 'productUpdate') {
      const supabaseService = createClient(supabaseUrl, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '')
      const orderId = (event === 'orderAdd' || event === 'orderUpdate') && data?.info?.id
        ? String(data.info.id) : null;
      // Nhanh bắn mỗi sự kiện 2 lần giống hệt: khóa chống trùng theo
      // nội dung, bản thứ hai bị bỏ qua ngay tại cửa hộp thư.
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(event + JSON.stringify(payload)));
      const dedupeKey = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
      const { error: queueErr } = await supabaseService.from('webhook_events').upsert({
        event,
        order_id: orderId,
        payload,
        dedupe_key: dedupeKey,
      }, { onConflict: 'dedupe_key', ignoreDuplicates: true });
      if (queueErr) {
        console.error(`❌ Webhook ${event}: không lưu được vào hộp thư:`, queueErr.message);
        return new Response(JSON.stringify({ error: 'Không lưu được webhook.' }), { status: 500 });
      }
      // Kích hoạt worker xử lý ngay (không chờ); quét dự phòng mỗi phút
      // bằng pg_cron nhặt nốt dòng sót/lỗi.
      const kick = fetch(`${supabaseUrl}/functions/v1/webhook-worker`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-cron-secret': Deno.env.get('CRON_SECRET') || '',
          'Authorization': `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''}`,
        },
        body: '{}',
      }).catch(() => {});
      const runtime = (globalThis as any).EdgeRuntime;
      if (runtime?.waitUntil) runtime.waitUntil(kick);
      return new Response(JSON.stringify({ success: true, queued: true }), {
        headers: { "Content-Type": "application/json" },
        status: 200,
      })
    }

    // ============================================
    // 1. XỬ LÝ TỒN KHO & SẢN PHẨM
    // ============================================
    if (event === 'inventoryChange') {

      // Nhanh.vn có thể gửi data là mảng (inventoryChange) hoặc object (productAdd/Update)
      const products = Array.isArray(data) ? data : [data];

      if (event === 'inventoryChange') {
        // Sự kiện inventoryChange: remain, shipping, available nằm ngay ngoài cùng của object
        const promises = products.map((prod: any) => {
          if (!prod.id) return Promise.resolve();

          const remain = Number(prod.remain || 0);
          const shipping = Number(prod.shipping || 0);

          return supabase.from('product_inventories').update({
            remain: remain,
            shipping: shipping,
            available: Number(prod.available || 0),
            on_hand: remain - shipping,
            last_synced: new Date().toISOString()
          }).eq('product_id', String(prod.id));
        });

        const results = await Promise.all(promises);

      }
    }

    // ============================================
    // 2. ĐƠN HOÀN 1 PHẦN (type 16) — BẢNG RIÊNG
    // ============================================
    // orderPartialReturn: đơn hoàn 1 phần tạo trên web/POS Nhanh.
    // Ghi vào bảng riêng partial_return_orders (có index theo đơn gốc
    // để báo cáo "chưa nhận" lọc nhanh), KHÔNG ghi vào orders /
    // order_products / order_histories — đơn hoàn 1 phần là biên nhận
    // hoàn kho, không phải đơn bán hàng.
    if (event === 'orderPartialReturn') {
      const info = data?.info || {};
      const channel = data?.channel || {};
      const originalOrder = data?.originalOrder || {};

      if (!info.id) return new Response("Missing Order ID", { status: 200 });

      const orderId = String(info.id);
      const newStatus = info.status ?? info.statusId ?? null;
      const createdAt = info.createdAt ? new Date(info.createdAt * 1000).toISOString() : new Date().toISOString();
      const updatedAt = info.updatedAt ? new Date(info.updatedAt * 1000).toISOString() : new Date().toISOString();
      const creatorName = info.createdBy?.name || info.sale?.name || '';

      // ID đơn gốc: thử lần lượt info.originalOrderId (payload đồng bộ
      // thật), originalOrder.id (theo docs webhook), cả 2 đường envelope.
      const pickFirst = (...cands: any[]) => {
        for (const c of cands) {
          if (c !== null && c !== undefined && c !== 0 && String(c).trim() !== '') return String(c);
        }
        return null;
      };
      const originalOrderId = pickFirst(
        info.originalOrderId,
        (data as any)?.data?.info?.originalOrderId,
        originalOrder?.id,
        (data as any)?.data?.originalOrder?.id,
      );
      const appOrderId = channel?.appOrderId || originalOrder?.channel?.appOrderId || null;
      // channel.appOrderId của đơn hoàn 1 phần có hậu tố 'R'
      // (VD '586714831070856213R') — bản gốc bỏ 'R' để nối đơn trả.
      const originalEcomOrderId = appOrderId ? String(appOrderId).replace(/R$/, '') : null;
      const shopId = channel?.shopId || channel?.appShopId || originalOrder?.channel?.appShopId || null;
      const saleChannel = channel.saleChannel || null;
      const products = Array.isArray(data?.products) ? data.products : null;

      const { error: partialError } = await supabase.from('partial_return_orders').upsert({
        id: orderId,
        original_order_id: originalOrderId,
        original_ecom_order_id: originalEcomOrderId,
        ecom_order_id: appOrderId ? String(appOrderId) : null,
        shop_id: shopId ? String(shopId) : null,
        sale_channel: saleChannel,
        status: newStatus,
        created_by_name: creatorName,
        products: products,
        raw_data: payload,
        created_at: createdAt,
        updated_at: updatedAt,
        synced_at: new Date().toISOString(),
      }, { onConflict: 'id' });
      if (partialError) console.error(`❌ Lỗi ghi đơn hoàn 1 phần ${orderId}:`, partialError.message);
    }

    return new Response(JSON.stringify({ success: true }), {
      headers: { "Content-Type": "application/json" },
      status: 200,
    })
  } catch (error: any) {
    console.error("❌ Lỗi cục bộ Webhook:", error.message);
    return new Response(JSON.stringify({ error: error.message }), { status: 200 })
  }
})
