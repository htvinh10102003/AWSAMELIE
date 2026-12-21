// ============================================================================
// netpost-quote — Proxy goi API tra cuu cuoc Netpost (trang cong khai).
//
// 1. POST JSON { action: 'get-config' } -> { avgProductWeightKg }:
//    can nang trung binh 1 san pham, doc tu system_configs key
//    netpost_avg_product_weight_kg (service-role), mac dinh 0,7 kg neu
//    chua co / khong hop le. Chi tra dung key nay, khong lo key khac.
// 2. POST JSON { originZone, destZone, weight, pieces?, dimensions?, isRemote? }
//   dimensions: [{ length, width, height }] (cm, tuy chon)
//   isRemote: true = di huyen/xa, vung sau vung xa (API tu cong 30% vao
//     cuoc chinh roi moi tinh PPNL 28% + VAT 8% — da kiem chung bang goi
//     that: HN->HN 1kg CPN, isDiHuyenxa=true: 20000 -> 26000, tong 35942d)
//
// Chuyen tiep y het trinh duyet tren trang netpost.vn/Home/tra_cuu_noi_dia:
//   POST https://netpost.vn/Home/TinhGia (FormData, khong can key/token),
//   kem header Referer. Tra lai NGUYEN JSON cua Netpost.
//   API tra gia theo tung dich vu (TOS, AMOUNT, FUEL_CHARGE, VAT,
//   VIETNAMESE_NET_AMT) NHUNG khong tra thoi gian (THOI_GIAN_DU_KIEN
//   null) — thoi gian lay theo bang gia o frontend.
//
// Verify JWT = false (trang cong khai goi, khong dang nhap). Khong secret,
// khong doc/ghi DB, khong auth. Timeout 15s.
// ============================================================================
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const DEFAULT_AVG_PRODUCT_WEIGHT_KG = 0.7;
const AVG_PRODUCT_WEIGHT_KEY = 'netpost_avg_product_weight_kg';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const NETPOST_URL = 'https://netpost.vn/Home/TinhGia';
const NETPOST_REFERER = 'https://netpost.vn/Home/tra_cuu_noi_dia';
const TIMEOUT_MS = 15000;

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const body = await req.json().catch(() => ({}));

    // Action get-config: chi tra can nang trung binh 1 san pham.
    if (body.action === 'get-config') {
      try {
        const supabaseAdmin = createClient(
          Deno.env.get('SUPABASE_URL') ?? '',
          Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
        );
        // Dual-host: khi deploy sang DB-BOT doc static_configs; khi con
        // o DB chinh bang do khong co nen fallback system_configs.
        let { data } = await supabaseAdmin
          .from('static_configs')
          .select('value')
          .eq('key', AVG_PRODUCT_WEIGHT_KEY)
          .maybeSingle();
        if (!data) {
          const fallback = await supabaseAdmin
            .from('system_configs')
            .select('value')
            .eq('key', AVG_PRODUCT_WEIGHT_KEY)
            .maybeSingle();
          data = fallback.data;
        }
        const n = parseFloat(String(data?.value ?? '').replace(',', '.'));
        const avg = Number.isFinite(n) && n > 0 ? n : DEFAULT_AVG_PRODUCT_WEIGHT_KG;
        return jsonResponse({ avgProductWeightKg: avg });
      } catch {
        return jsonResponse({ avgProductWeightKg: DEFAULT_AVG_PRODUCT_WEIGHT_KG });
      }
    }

    const originZone = body.originZone ?? body.ORIGIN_ZONE;
    const destZone = body.destZone ?? body.DEST_ZONE;
    const weight = body.weight ?? body.WEIGHT;

    if (originZone === undefined || destZone === undefined || !weight || Number(weight) <= 0) {
      return jsonResponse({ error: 'Thiếu originZone / destZone / weight hợp lệ.' }, 400);
    }

    const pieces = Number(body.pieces ?? body.NO_PIECES ?? 1) || 1;
    const dimensions = Array.isArray(body.dimensions) ? body.dimensions : [];
    const isRemote =
      body.isRemote === true || body.isRemote === 'true' ||
      body.isDiHuyenxa === true || body.isDiHuyenxa === 'true';

    const lst_kich_thuoc = dimensions.map((d: Record<string, unknown>) => ({
      SO_KIEN: Number(d.pieces ?? d.SO_KIEN ?? 1) || 1,
      CHIEU_DAI: Number(d.length ?? d.CHIEU_DAI ?? 0) || 0,
      CHIEU_RONG: Number(d.width ?? d.CHIEU_RONG ?? 0) || 0,
      CHIEU_CAO: Number(d.height ?? d.CHIEU_CAO ?? 0) || 0,
    }));

    // API Netpost doc so kieu Viet Nam (dau phay thap phan): gui "0.7"
    // (dau cham) thi API doc thanh 0kg va tra toan 0d. Da kiem chung
    // 08/12: WEIGHT "0,7" -> CPN Tay Ninh 82.668d (khop trang
    // netpost.vn), "0.7" -> 0d, "1,5" -> 107.827d. Trang Netpost gui
    // nguyen gia tri o nhap (GetValue) nen cung la dau phay.
    const weightStr = String(weight).replace('.', ',');
    const form = new FormData();
    form.append('WEIGHT', weightStr);
    form.append('NO_PIECES', String(pieces));
    form.append('DEST_ZONE', String(destZone));
    form.append('ORIGIN_ZONE', String(originZone));
    form.append('isQuocTe', 'False');
    form.append('lst_kich_thuoc', JSON.stringify(lst_kich_thuoc));
    form.append('isDiHuyenxa', isRemote ? 'true' : 'false');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(NETPOST_URL, {
        method: 'POST',
        headers: { 'Referer': NETPOST_REFERER },
        body: form,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    const text = await res.text();
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return jsonResponse({ error: 'Netpost trả về dữ liệu không phải JSON.' }, 502);
    }
    return jsonResponse(data);
  } catch (error) {
    const isTimeout = (error as Error)?.name === 'AbortError';
    return jsonResponse(
      { error: isTimeout ? 'Netpost tra cứu quá chậm (timeout 15s).' : String((error as Error)?.message || error) },
      isTimeout ? 504 : 500,
    );
  }
});
