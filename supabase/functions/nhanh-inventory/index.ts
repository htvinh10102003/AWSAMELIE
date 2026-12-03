import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// Tạo phiếu Nhập / Xuất kho trên Nhanh.vn (tab Nhập / Xuất kho trong
// trang Tồn kho thực tế). Gọi 4 API POS inventory của Nhanh:
// - importsupplier  : nhập hàng từ nhà cung cấp
// - exportsupplier : xuất (trả) hàng cho nhà cung cấp
// - importother    : nhập kho khác (không qua NCC)
// - exportother    : xuất kho khác
// Chỉ gửi depotId + products[{id, quantity}] + description (+ supplierId
// cho 2 loại NCC). KHÔNG gửi giá / chiết khấu / VAT / thanh toán.
// supplierId lấy từ system_configs key default_supplier_id (cài trong
// Admin); chưa cài mà gọi loại NCC thì trả lỗi, không tự bịa ID.
// Chỉ Tài khoản Chủ được gọi (ghi kho là thao tác nhạy cảm).

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const SUPER_OWNER_EMAIL = 'contact.hotavinh@gmail.com';

const ACTIONS: Record<string, string> = {
  importsupplier: '/inventory/importsupplier',
  exportsupplier: '/inventory/exportsupplier',
  importother: '/inventory/importother',
  exportother: '/inventory/exportother',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
      { auth: { persistSession: false } }
    );

    // Xác thực owner bằng JWT của chính người gọi (như nhanh-order-actions).
    const token = (req.headers.get('Authorization') ?? '').replace('Bearer ', '');
    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token);
    if (authError || !user) {
      return json({ success: false, message: 'Không thể xác thực phiên đăng nhập!' }, 401);
    }
    const isOwner = user.user_metadata?.is_owner === true || user.user_metadata?.is_owner === 'true' || user.email === SUPER_OWNER_EMAIL;
    if (!isOwner) {
      return json({ success: false, message: 'Chỉ Tài khoản Chủ mới được tạo phiếu Nhập / Xuất kho.' }, 403);
    }

    const payload = await req.json().catch(() => ({}));
    const { action } = payload;
    const path = ACTIONS[String(action || '')];
    if (!path) {
      return json({ success: false, message: 'Loại phiếu không hợp lệ.' }, 400);
    }

    const depotId = parseInt(String(payload.depotId ?? ''), 10);
    if (Number.isNaN(depotId)) {
      return json({ success: false, message: 'Chưa chọn kho.' }, 400);
    }
    const rawProducts: unknown[] = Array.isArray(payload.products) ? payload.products : [];
    const products = rawProducts
      .map((p: any) => ({ id: parseInt(String(p?.id ?? ''), 10), quantity: Number(p?.quantity ?? 0) }))
      .filter((p) => !Number.isNaN(p.id) && p.quantity > 0);
    if (products.length === 0) {
      return json({ success: false, message: 'Phiếu chưa có sản phẩm nào (cần ID sản phẩm và số lượng > 0).' }, 400);
    }
    const description = typeof payload.description === 'string' ? payload.description : '';

    const { data: configs } = await supabaseAdmin
      .from('system_configs')
      .select('key, value')
      .in('key', ['nhanh_app_id', 'nhanh_business_id', 'nhanh_access_token', 'default_supplier_id']);
    const configMap: Record<string, string> = {};
    configs?.forEach((c) => { configMap[c.key] = c.value; });
    const accessToken = configMap['nhanh_access_token'];
    const appId = configMap['nhanh_app_id'];
    const bizId = configMap['nhanh_business_id'] || '';
    if (!accessToken || !appId) {
      return json({ success: false, message: 'Chưa cấu hình API Nhanh.vn (thiếu App ID hoặc Access Token). Vào Admin cấu hình lại rồi thử lại.' });
    }

    const isSupplierAction = action === 'importsupplier' || action === 'exportsupplier';
    let supplierId: number | null = null;
    if (isSupplierAction) {
      supplierId = parseInt(String(configMap['default_supplier_id'] ?? ''), 10);
      if (Number.isNaN(supplierId)) {
        return json({ success: false, message: 'Chưa cài NCC mặc định trong Admin' });
      }
    }

    const parseNhanh = async (res: Response) => {
      const text = await res.text();
      try { return JSON.parse(text); } catch {
        return { code: 0, messages: [`Nhanh.vn trả về dữ liệu không đọc được: ${text.substring(0, 200)}`] };
      }
    };
    const nhanhErr = (r: any) =>
      Array.isArray(r.messages) ? r.messages.join(', ') : (r.messages || r.message || r.errorCode || 'Nhanh.vn từ chối yêu cầu.');

    const body: Record<string, unknown> = { depotId, products, description };
    if (supplierId !== null) body.supplierId = supplierId;

    let result: any;
    try {
      const res = await fetch(`https://pos.open.nhanh.vn/v3.0${path}?appId=${appId}&businessId=${bizId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': accessToken },
        body: JSON.stringify(body),
      });
      result = await parseNhanh(res);
    } catch (e: any) {
      return json({ success: false, message: `Không gọi được Nhanh.vn: ${e?.message || e}` });
    }

    const direction = String(action).startsWith('import') ? 'import' : 'export';
    const kind = isSupplierAction ? 'supplier' : 'other';
    const totalQuantity = products.reduce((s, p) => s + p.quantity, 0);
    const receiptId = result?.code === 1 && result?.data?.id != null ? String(result.data.id) : null;
    // Ghi log phiếu kho cho Owner kiểm tra lại sau (best-effort, lỗi thì bỏ qua).
    try {
      await supabaseAdmin.from('admin_action_logs').insert({
        user_id: user.id,
        user_email: user.email || null,
        action: direction === 'import' ? 'inventory_import' : 'inventory_export',
        target_type: 'inventory_receipt',
        target_id: receiptId,
        details: {
          direction, kind, depotId,
          productCount: products.length, totalQuantity, description,
          nhanhAction: action,
        },
        result: result?.code === 1 ? 'ok' : 'failed',
      });
    } catch { /* Bỏ qua lỗi ghi log */ }

    if (result?.code !== 1) {
      return json({ success: false, message: nhanhErr(result) });
    }
    return json({ success: true, receiptId, totalAmount: result?.data?.totalAmount ?? null });
  } catch (e: any) {
    return json({ success: false, message: `Lỗi hệ thống: ${e?.message || e}` }, 500);
  }
});
