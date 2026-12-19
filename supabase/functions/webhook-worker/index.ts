import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// Gia tri don sau giam gia (khong ship) = tong totalAmount san pham, ca 2 shape raw.
function computeOrderValue(raw: any): number {
  const products = (Array.isArray(raw?.products) && raw.products.length ? raw.products : raw?.data?.products) || [];
  let total = 0;
  for (const pr of products) total += Number(pr.totalAmount ?? ((Number(pr.price)||0)*(Number(pr.quantity)||0) - (Number(pr.discount)||0))) || 0;
  return total;
}

// Cot gon khach/tien giu lai sau khi raw_data bi xoa (>3 thang).
function slimOrderFields(raw: any): any {
  const d = raw?.data && !raw?.shippingAddress ? raw.data : raw;
  const ship = d?.shippingAddress || {};
  const total = computeOrderValue(raw) + (Number(d?.carrier?.customerShipFee) || 0);
  const prepaid = (Number(d?.payment?.transfer?.amount) || 0) + (Number(d?.payment?.deposit?.amount) || 0);
  return {
    customer_name: ship.name || null,
    customer_phone: ship.mobile || null,
    customer_address: ship.address || null,
    order_total: total,
    cod_amount: Math.max(total - prepaid, 0),
  };
}


// Worker xử lý hộp thư webhook_events (13/12/2026): webhook đơn hàng +
// sản phẩm được nhanh-webhook lưu nguyên payload vào bảng, worker này
// lấy dần theo thứ tự nhận và ghi vào orders/order_products/
// product_inventories. Được kích hoạt ngay sau mỗi webhook và quét dự
// phòng mỗi phút bằng pg_cron. Gate bằng x-cron-secret (CRON_SECRET).

const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

async function processOrderEvent(supabase: any, payload: any) {
  const data = payload?.data || {};
  const info = data?.info || {};
  const carrier = data?.carrier || {};
  const channel = data?.channel || {};
  const originalOrder = data?.originalOrder || {};
  if (!info.id) return;

  const orderId = String(info.id);
  const newStatus = info.status ?? info.statusId ?? null;
  const createdAt = info.createdAt ? new Date(info.createdAt * 1000).toISOString() : new Date().toISOString();
  const payloadUpdatedAt = info.updatedAt ? new Date(info.updatedAt * 1000) : null;
  const updatedAt = payloadUpdatedAt ? payloadUpdatedAt.toISOString() : new Date().toISOString();
  const payloadPackedAt = info.packedAt ? new Date(info.packedAt * 1000).toISOString() : null;
  const creatorName = info.createdBy?.name || info.sale?.name || '';
  const ecomOrderId = channel?.appOrderId || originalOrder?.channel?.appOrderId || null;
  const saleChannel = channel.saleChannel || null;
  const isEcom = saleChannel === 42 || saleChannel === 48;

  const { data: existingOrder } = await supabase
    .from('orders')
    .select('status, packed_at, carrier_code, updated_at')
    .eq('id', orderId)
    .maybeSingle();

  // Bản cũ hơn dữ liệu hiện có thì bỏ, không ghi đè ngược trạng thái.
  if (existingOrder?.updated_at && payloadUpdatedAt
    && payloadUpdatedAt.getTime() < new Date(existingOrder.updated_at).getTime()) {
    return;
  }

  const oldStatus = existingOrder?.status ?? null;
  let finalPackedAt = existingOrder?.packed_at ?? null;
  if (isEcom) {
    if (payloadPackedAt) finalPackedAt = payloadPackedAt;
  } else if (newStatus === 40 && oldStatus !== 40) {
    finalPackedAt = new Date().toISOString();
  } else if (payloadPackedAt && !finalPackedAt) {
    finalPackedAt = payloadPackedAt;
  }

  const mappedOrder = {
    id: orderId,
    depot_id: info.depotId || null,
    created_by_name: creatorName,
    created_at: createdAt,
    updated_at: updatedAt,
    packed_at: finalPackedAt,
    // Trạng thái/mã vận đơn trống trong payload thì giữ bản đang có,
    // không xóa mất dữ liệu đã nhận trước đó.
    status: newStatus ?? oldStatus,
    description: info.description || '',
    private_description: info.privateDescription || '',
    tracking_url: info.trackingUrl || '',
    sale_channel: saleChannel,
    traffic_source: channel.trafficSource?.name || '',
    carrier_name: carrier.name || existingOrder?.carrier_name || '',
    carrier_code: carrier.carrierCode || existingOrder?.carrier_code || '',
    is_declared_fee: carrier.declaredFee ? 1 : 0,
    ecom_order_id: ecomOrderId,
    raw_data: payload,
    order_value: computeOrderValue(payload),
    ...slimOrderFields(payload),
    ...(Array.isArray(info.handoverIds) && info.handoverIds.length ? { handover_ids: info.handoverIds.map(String) } : {}),
  };

  const { error: orderError } = await supabase.from('orders').upsert(mappedOrder, { onConflict: 'id' });
  if (orderError) throw new Error(`Upsert đơn ${orderId}: ${orderError.message}`);

  if (mappedOrder.status !== oldStatus) {
    const { error: historyErr } = await supabase.from('order_histories').insert([{
      id: crypto.randomUUID(),
      order_id: orderId,
      created_at: new Date().toISOString(),
      created_by_name: creatorName,
      status_old: oldStatus,
      status_new: mappedOrder.status,
      step: null,
    }]);
    if (historyErr) throw new Error(`Lịch sử đơn ${orderId}: ${historyErr.message}`);
  }

  const orderProducts = data?.products || [];
  if (Array.isArray(orderProducts) && orderProducts.length > 0) {
    const { error: delErr } = await supabase.from('order_products').delete().eq('order_id', orderId);
    if (delErr) throw new Error(`Xóa SP cũ đơn ${orderId}: ${delErr.message}`);
    const deduped = new Map<string, any>();
    for (const prod of orderProducts) {
      const pid = String(prod.id || '');
      const qty = Number(prod.quantity || 0);
      const existing = deduped.get(pid);
      if (existing) existing.quantity += qty;
      else deduped.set(pid, {
        order_id: orderId,
        product_id: pid,
        product_code: String(prod.code || ''),
        product_name: prod.name || '',
        quantity: qty,
      });
    }
    const { error: prodError } = await supabase
      .from('order_products')
      .upsert([...deduped.values()], { onConflict: 'order_id,product_id' });
    if (prodError) throw new Error(`Đồng bộ SP đơn ${orderId}: ${prodError.message}`);
  }
}

async function processProductEvent(supabase: any, payload: any) {
  const data = payload?.data;
  const products = Array.isArray(data) ? data : [data];
  const rows: any[] = [];
  products.forEach((prod: any) => {
    if (!prod?.id) return;
    const remain = Number(prod.inventory?.remain || 0);
    const shipping = Number(prod.inventory?.shipping || 0);
    rows.push({
      product_id: String(prod.id),
      product_code: String(prod.code || prod.barcode || ''),
      product_name: String(prod.name || ''),
      remain,
      shipping,
      available: Number(prod.inventory?.available || 0),
      on_hand: remain - shipping,
      last_synced: new Date().toISOString(),
    });
  });
  if (rows.length === 0) return;
  const { error } = await supabase.from('product_inventories').upsert(rows, { onConflict: 'product_id' });
  if (error) throw new Error(`Upsert sản phẩm: ${error.message}`);
}

serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  const secret = Deno.env.get('CRON_SECRET') || '';
  const got = req.headers.get('x-cron-secret') || '';
  if (!secret || got !== secret) {
    return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
  }

  const supabase = createClient(supabaseUrl, serviceKey);
  let done = 0;
  let failed = 0;
  // Lấy dần từng mẻ cho đến khi hết việc chờ (tối đa 10 mẻ/lần gọi).
  for (let round = 0; round < 10; round += 1) {
    const { data: rows, error } = await supabase.rpc('claim_webhook_events', { p_limit: 50 });
    if (error) {
      return new Response(JSON.stringify({ error: error.message, done, failed }), { status: 500 });
    }
    if (!rows || rows.length === 0) break;
    for (const row of rows) {
      try {
        if (row.event === 'orderAdd' || row.event === 'orderUpdate') {
          await processOrderEvent(supabase, row.payload);
        } else if (row.event === 'productAdd' || row.event === 'productUpdate') {
          await processProductEvent(supabase, row.payload);
        }
        await supabase.from('webhook_events')
          .update({ status: 'done', processed_at: new Date().toISOString(), last_error: null })
          .eq('id', row.id);
        done += 1;
      } catch (e: any) {
        await supabase.from('webhook_events')
          .update({ status: 'failed', last_error: String(e?.message || e).slice(0, 500) })
          .eq('id', row.id);
        failed += 1;
      }
    }
    if (rows.length < 50) break;
  }
  return new Response(JSON.stringify({ success: true, done, failed }), {
    headers: { 'Content-Type': 'application/json' },
    status: 200,
  });
});
