import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { formatStockSheet } from "./stock-sheet.ts";
import { sanitizeAiSql } from "./sql-guard.ts";
import { checkOrderStockConclusion } from "./check-order.ts";
import { fetchUnpackedReasonBreakdown, formatUnpackedReasonLines } from "./unpacked-reasons.ts";

// MCP server bao cao kho AWSAMELIE (JSON-RPC 2.0 over HTTP).
// Auth: header x-mcp-secret = system_secrets.wms_mcp_secret.
// Tools chi doc: check_order, check_stock_sheet, doanh_so,
// overdue_orders, stale_orders, summary_today, thieu_hang,
// printable_count, query_database (SELECT qua ai_readonly_sql).
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-mcp-secret", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const admin = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
async function getSecret(sb: any, key: string) { const { data } = await sb.from("system_secrets").select("value").eq("key", key).maybeSingle(); return data?.value || ""; }
const vnNow = () => new Date(Date.now() + 7 * 3600 * 1000);
const vnDateStr = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,"0")}-${String(d.getUTCDate()).padStart(2,"0")}`;
function displayId(o: any) { const ch = Number(o.sale_channel); return (ch===42||ch===48) && o.ecom_order_id ? String(o.ecom_order_id) : String(o.id); }
const STATUS_NAMES: Record<number,string> = {40:"Đã đóng gói",42:"Đang đóng gói",43:"Chờ thu gom",54:"Đơn mới",55:"Đang xác nhận",56:"Đã xác nhận",57:"Chờ khách xác nhận",58:"Hãng vận chuyển hủy",59:"Đang chuyển",60:"Thành công",61:"Thất bại",63:"Khách hủy",64:"Hệ thống hủy",68:"Hết hàng",71:"Đang chuyển hoàn",72:"Đã chuyển hoàn",73:"Đổi kho",74:"Xác nhận hoàn"};
async function fetchAll(sb: any, table: string, select: string, build: (q: any) => any) {
  const first = await build(sb.from(table).select(select, { count: "exact" })).range(0, 999);
  if (first.error) throw first.error;
  const out: any[] = [...(first.data || [])];
  const total = first.count ?? out.length;
  if (total <= 1000) return out;
  const ranges: number[] = []; for (let from = 1000; from < total; from += 1000) ranges.push(from);
  const pages = await Promise.all(ranges.map((from) => build(sb.from(table).select(select)).range(from, from + 999)));
  for (const pg of pages) { if (pg.error) throw pg.error; out.push(...(pg.data || [])); }
  return out;
}
function isWarning(o: any, nowVn: Date) {
  const ch = String(o.sale_channel); if (ch !== "42" && ch !== "48") return false;
  if (nowVn.getUTCDay() === 0) return false;
  const c = new Date(new Date(o.confirmed_at || o.created_at).getTime() + 7*3600*1000);
  const same = (a: Date, b: Date) => a.getUTCFullYear()===b.getUTCFullYear() && a.getUTCMonth()===b.getUTCMonth() && a.getUTCDate()===b.getUTCDate();
  const startToday = Date.UTC(nowVn.getUTCFullYear(), nowVn.getUTCMonth(), nowVn.getUTCDate());
  if (nowVn.getUTCHours() < 12) return c.getTime() < startToday;
  return (same(c, nowVn) && c.getUTCHours() < 18) || c.getTime() < startToday;
}
let allocCache: { at: number; data: any } | null = null;
async function allocation(sb: any) {
  if (allocCache && Date.now() - allocCache.at < 30000) return allocCache.data;
  const ar = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/wms-allocation`, { method: "POST", headers: { Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`, "Content-Type": "application/json" }, body: "{}", signal: AbortSignal.timeout(20000) });
  const data = await ar.json().catch(() => null);
  if (data) allocCache = { at: Date.now(), data };
  return data;
}
let secretCache: { at: number; value: string } | null = null;
async function mcpSecret(sb: any) {
  if (secretCache && Date.now() - secretCache.at < 60000) return secretCache.value;
  const value = await getSecret(sb, "wms_mcp_secret");
  secretCache = { at: Date.now(), value };
  return value;
}
let sheetCache: { at: number; csv: string } | null = null;

const TOOLS = [
  { name: "check_order", description: "Tra cứu một đơn theo ID Nhanh, mã đơn sàn hoặc mã vận đơn: trạng thái, hãng, sản phẩm, đủ/thiếu hàng, khách hàng, SĐT, địa chỉ và toàn bộ raw data (info, products, gifts, payment, shippingAddress, carrier, channel)", inputSchema: { type: "object", properties: { code: { type: "string", description: "Mã đơn" } }, required: ["code"] } },
  { name: "check_stock_sheet", description: "Tra sheet theo dõi hàng theo header thật: số lượng đặt/đã giao/còn lại, ngày đặt, PO và ngày dự kiến trả hàng của một mã sản phẩm; ô dự kiến trống được ghi chưa điền", inputSchema: { type: "object", properties: { code: { type: "string", description: "Mã số sản phẩm, vd 685" } }, required: ["code"] } },
  { name: "doanh_so", description: "Doanh số nhân viên kênh Admin theo kỳ tương đối: hôm nay, hôm qua, tuần này, tuần trước, tháng này, tháng trước, năm nay, năm trước, X ngày qua; hoặc tháng/ngày cụ thể. Truyền period nguyên văn cụm thời gian người dùng nói", inputSchema: { type: "object", properties: { period: { type: "string", description: "Kỳ: hôm nay/hôm qua/tuần này/tuần trước/tháng này/tháng trước/năm nay/năm trước/7 ngày qua" }, month: { type: "string", description: "Tháng, vd T11 hoặc 11/2026; bỏ trống nếu dùng date" }, date: { type: "string", description: "Ngày cụ thể: 'today'/'hôm nay' hoặc dd/mm/yyyy" }, name: { type: "string", description: "Tên nhân viên tạo đơn" } }, required: ["name"] } },
  { name: "overdue_orders", description: "Danh sách đơn quá hạn cần đi gấp hôm nay (tính từ giờ xác nhận)", inputSchema: { type: "object", properties: {} } },
  { name: "stale_orders", description: "Danh sách đơn có mã vận đơn, đủ hàng quá 1 ngày chưa đóng gói", inputSchema: { type: "object", properties: {} } },
  { name: "summary_today", description: "Tổng kết hôm nay: đã đóng gói, chưa đóng gói cần trả về kèm breakdown lý do nhân viên điền/chưa điền, bị hủy, đã in", inputSchema: { type: "object", properties: {} } },
  { name: "thieu_hang", description: "Sản phẩm của đơn quá 15 ngày vẫn thiếu hàng, top 20 thiếu nhiều nhất", inputSchema: { type: "object", properties: {} } },
  { name: "printable_count", description: "Đếm đơn Shopee/TikTok đủ hàng để in", inputSchema: { type: "object", properties: {} } },
  { name: "query_database", description: "Chạy một câu SELECT PostgreSQL chỉ đọc trên database kho (tối đa 200 dòng, bảng khóa bí mật bị chặn)", inputSchema: { type: "object", properties: { sql: { type: "string", description: "Câu SELECT duy nhất" } }, required: ["sql"] } },
];

async function callTool(sb: any, name: string, args: any): Promise<string> {
  const today = vnDateStr(vnNow());
  const dayStart = `${today}T00:00:00+07:00`; const dayEnd = `${today}T23:59:59+07:00`;
  if (name === "check_order") {
    const code = String(args?.code || "").trim().replace(/[,()"]/g, "");
    const { data: rows } = await sb.from("orders").select("id,sale_channel,ecom_order_id,carrier_code,carrier_name,status,packed_at,printed_at,created_by_name,description,private_description,raw_data,customer_name,customer_phone,customer_address,cod_amount,order_total,order_value,order_products(product_name,quantity)").or(`id.eq.${/^\d+$/.test(code)?code:-1},ecom_order_id.eq.${code},carrier_code.eq.${code}`).limit(1);
    const o = rows?.[0];
    if (!o) return `Không tìm thấy đơn ${code}`;
    let shortNames: string[] | null = null;
    try {
      const alloc = await allocation(sb);
      const found = [...(alloc?.printable||[]),...(alloc?.holding||[]),...(alloc?.outOfStock||[])].find((x:any)=>String(x.id)===String(o.id));
      if (found) shortNames = (found.debug_shortItems||[]).map((i:any)=>`${i.name} thiếu ${i.missing}`);
    } catch {}
    const products = (o.order_products||[]).map((p:any)=>`${p.product_name} x${p.quantity}`).join("; ");
    const rawRoot = o.raw_data?.data && typeof o.raw_data.data === "object" ? o.raw_data.data : (o.raw_data || {});
    const addr = rawRoot.shippingAddress || {};
    const cName = addr.name || o.customer_name, cPhone = addr.mobile || o.customer_phone, cAddr = addr.address || o.customer_address;
    const customer = [cName ? `Khách: ${cName}` : "", cPhone ? `SĐT: ${cPhone}` : "", cAddr ? `Địa chỉ: ${cAddr}` : "", o.order_total!=null ? `Tổng tiền: ${Number(o.order_total).toLocaleString("vi-VN")}đ` : "", o.cod_amount!=null ? `COD: ${Number(o.cod_amount).toLocaleString("vi-VN")}đ` : ""].filter(Boolean).join(", ");
    const sections: Record<string, unknown> = {};
    for (const k of ["info","products","gifts","payment","shippingAddress","carrier","channel"]) {
      if (rawRoot[k] !== undefined && rawRoot[k] !== null && !(Array.isArray(rawRoot[k]) && !rawRoot[k].length)) sections[k] = rawRoot[k];
    }
    let rawText = "";
    try { rawText = JSON.stringify(sections); } catch { rawText = ""; }
    if (rawText.length > 6000) rawText = rawText.slice(0, 6000) + "…(raw_data đã cắt bớt)";
    const notes = [o.description ? `Ghi chú: ${o.description}` : "", o.private_description ? `Ghi chú nội bộ: ${o.private_description}` : ""].filter(Boolean).join(". ");
    return `Đơn ${displayId(o)} (ID Nhanh ${o.id}), trạng thái ${STATUS_NAMES[Number(o.status)]||o.status}, hãng ${o.carrier_name||"chưa có"}, mã vận đơn ${o.carrier_code||"chưa có"}, nhân viên tạo ${o.created_by_name||"không rõ"}, sản phẩm: ${products}. ${checkOrderStockConclusion(o.order_products, shortNames)}${customer?`. ${customer}`:""}${notes?`. ${notes}`:""}${rawText && rawText !== "{}" ? `\nRaw data đầy đủ của đơn (info, products, gifts, payment, shippingAddress, carrier, channel): ${rawText}` : ""}`;
  }
  if (name === "check_stock_sheet") {
    const code = String(args?.code || "").trim();
    if (!sheetCache || Date.now() - sheetCache.at > 60000) sheetCache = { at: Date.now(), csv: await (await fetch("https://docs.google.com/spreadsheets/d/1qbCQQHRuxOCMYCH1mDbyfCTo9WmJpkeSpyIaMNFZBD0/export?format=csv&gid=0", { signal: AbortSignal.timeout(15000) })).text() };
    return formatStockSheet(sheetCache.csv, code);
  }
  if (name === "doanh_so") {
    const nameArg = String(args?.name || "").trim();
    if (!nameArg) return "Thiếu tên nhân viên";
    const norm = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase().trim();
    const rawPeriod = String(args?.period || args?.date || args?.month || "").trim();
    const per = norm(rawPeriod);
    const now = vnNow(); const Y=now.getUTCFullYear(), M=now.getUTCMonth(), D=now.getUTCDate();
    const fmt=(d:Date)=>`${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,"0")}-${String(d.getUTCDate()).padStart(2,"0")}`;
    const day=(y:number,m:number,d:number)=>new Date(Date.UTC(y,m,d));
    let startD:Date, endD:Date, label="";
    const dm = rawPeriod.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    const mm = rawPeriod.toUpperCase().match(/^T?(\d{1,2})(?:\/(\d{4}))?$/);
    const xdays = per.match(/^(\d+)\s*ngay\s*(qua|gan day|vua qua)?$/);
    if (["hom nay","today","ngay hom nay"].includes(per)) { startD=day(Y,M,D); endD=day(Y,M,D+1); label=`hôm nay ${fmt(startD)}`; }
    else if (["hom qua","yesterday","ngay hom qua"].includes(per)) { startD=day(Y,M,D-1); endD=day(Y,M,D); label=`hôm qua ${fmt(startD)}`; }
    else if (["tuan nay","this week"].includes(per) || ["tuan truoc","last week"].includes(per)) { const dow=(now.getUTCDay()+6)%7; const mon=day(Y,M,D-dow-(per.includes("truoc")||per.includes("last")?7:0)); startD=mon; endD=day(mon.getUTCFullYear(),mon.getUTCMonth(),mon.getUTCDate()+7); label=`${per.includes("truoc")?"tuần trước":"tuần này"} ${fmt(startD)} đến ${fmt(day(endD.getUTCFullYear(),endD.getUTCMonth(),endD.getUTCDate()-1))}`; }
    else if (["thang nay","this month"].includes(per)) { startD=day(Y,M,1); endD=day(Y,M+1,1); label=`tháng này T${M+1}/${Y}`; }
    else if (["thang truoc","last month"].includes(per)) { startD=day(Y,M-1,1); endD=day(Y,M,1); label=`tháng trước T${startD.getUTCMonth()+1}/${startD.getUTCFullYear()}`; }
    else if (["nam nay","this year"].includes(per)) { startD=day(Y,0,1); endD=day(Y+1,0,1); label=`năm nay ${Y}`; }
    else if (["nam truoc","last year"].includes(per)) { startD=day(Y-1,0,1); endD=day(Y,0,1); label=`năm trước ${Y-1}`; }
    else if (xdays) { const n=Math.min(366,Math.max(1,Number(xdays[1]))); startD=day(Y,M,D-n+1); endD=day(Y,M,D+1); label=`${n} ngày qua ${fmt(startD)} đến ${fmt(day(Y,M,D))}`; }
    else if (dm) { startD=day(Number(dm[3]),Number(dm[2])-1,Number(dm[1])); endD=day(startD.getUTCFullYear(),startD.getUTCMonth(),startD.getUTCDate()+1); label=`ngày ${fmt(startD)}`; }
    else if (/^\d{4}-\d{2}-\d{2}$/.test(rawPeriod)) { const [y,m,d]=rawPeriod.split("-").map(Number); startD=day(y,m-1,d); endD=day(y,m-1,d+1); label=`ngày ${rawPeriod}`; }
    else if (mm) { let month=Number(mm[1]); let year=mm[2]?Number(mm[2]):Y; if(!mm[2]&&month>M+1)year-=1; if(month<1||month>12)return "Tháng không hợp lệ"; startD=day(year,month-1,1); endD=day(year,month,1); label=`T${month}/${year}`; }
    else return "Kỳ không hợp lệ, dùng hôm nay/hôm qua/tuần này/tuần trước/tháng này/tháng trước/năm nay/năm trước/X ngày qua";
    const rows = await fetchAll(sb, "orders", "id,status,sale_channel,created_by_name,private_description,order_value", (q:any)=>q.gte("created_at",`${fmt(startD)}T00:00:00+07:00`).lt("created_at",`${fmt(endD)}T00:00:00+07:00`).eq("sale_channel",1).not("status","in","(58,63,64)"));
    const names = [...new Set(rows.map((r:any)=>String(r.created_by_name||"").trim()).filter(Boolean))];
    const matched = names.filter((n)=>norm(n) === norm(nameArg));
    const partial = matched.length ? matched : names.filter((n)=>norm(n).includes(norm(nameArg)));
    if (!partial.length) return `Doanh số ${label} của ${nameArg} là 0 đ từ 0 đơn`;
    if (partial.length > 1) return `Tên ${nameArg} khớp nhiều người: ${partial.join(", ")}`;
    const emp = partial[0];
    const mine = rows.filter((r:any)=>String(r.created_by_name||"").trim() === emp && ![58,63,64].includes(Number(r.status)) && !norm(String(r.private_description||"")).includes("copy tu don"));
    let total = mine.reduce((sum:number,r:any)=>sum+(Number(r.order_value)||0),0);
    const missing = mine.filter((r:any)=>r.order_value===null||r.order_value===undefined);
    if (missing.length) { const ids=missing.map((r:any)=>r.id); for(let i=0;i<ids.length;i+=200){ const {data} = await sb.from("orders").select("id,products:raw_data->products,products2:raw_data->data->products").in("id",ids.slice(i,i+200)); for(const r of (data||[])) for(const pr of ((Array.isArray(r.products)&&r.products.length?r.products:r.products2)||[])) total += Number(pr.totalAmount ?? ((Number(pr.price)||0)*(Number(pr.quantity)||0)-(Number(pr.discount)||0)))||0; } }
    return `Doanh số ${label} của ${emp} là ${total.toLocaleString("vi-VN")} đ từ ${mine.length} đơn`;
  }
  if (name === "overdue_orders") {
    const orders = await fetchAll(sb, "orders", "id,created_at,carrier_code,status,sale_channel,ecom_order_id,printed_at", (q:any)=>q.gte("printed_at",dayStart).lte("printed_at",dayEnd).in("sale_channel",[42,48]).not("status","in","(40,43,59,60,61,71,72,74,58,63,64)"));
    const confMap: Record<string,string> = {};
    const ids = orders.map((o:any)=>o.id);
    const chunks: any[][] = []; for (let i=0;i<ids.length;i+=200) chunks.push(ids.slice(i,i+200));
    const histResults = await Promise.all(chunks.map((c) => sb.from("order_histories").select("order_id,created_at").in("order_id", c).in("status_new",[56,57]).order("created_at",{ascending:true})));
    for (const { data: hist } of histResults) (hist||[]).forEach((h:any)=>{ const k=String(h.order_id); if(!confMap[k] || h.created_at < confMap[k]) confMap[k] = h.created_at; });
    orders.forEach((o:any)=>{ if (confMap[String(o.id)]) o.confirmed_at = confMap[String(o.id)]; });
    const red = orders.filter((o:any)=>![40,43,59,60,61,71,72,74,58,63,64].includes(Number(o.status)) && isWarning(o, vnNow()));
    return red.length ? `Đơn quá hạn cần đi gấp ${today} (${red.length} đơn):\n${red.slice(0,100).map((o:any)=>`- ${displayId(o)}${o.carrier_code?` | ${o.carrier_code}`:""}`).join("\n")}` : `Không có đơn quá hạn hôm nay ${today}`;
  }
  if (name === "stale_orders") {
    const cutoff = new Date(Date.now() - 24*3600*1000).toISOString();
    const dates = await fetchAll(sb, "orders_printabledate", "order_id,printable_date", (q:any)=>q.lt("printable_date",cutoff));
    const ids = dates.map((d:any)=>String(d.order_id));
    const orders: any[] = [];
    const chunks: string[][] = []; for (let i=0;i<ids.length;i+=200) chunks.push(ids.slice(i,i+200));
    const results = await Promise.all(chunks.map((c) => sb.from("orders").select("id,carrier_code,status,sale_channel,ecom_order_id").in("id",c).in("status",[54,55,56,57,42]).not("carrier_code","is",null)));
    for (const {data,error} of results){ if(error) throw error; orders.push(...(data||[])); }
    const stale = orders.filter((o:any)=>o.carrier_code && [54,55,56,57,42].includes(Number(o.status)));
    return stale.length ? `Đơn có mã vận đơn, đủ hàng quá 1 ngày (${stale.length} đơn):\n${stale.slice(0,100).map((o:any)=>`- ${displayId(o)} | ${o.carrier_code}`).join("\n")}` : "Không có đơn đủ hàng quá 1 ngày";
  }
  if (name === "summary_today") {
    const cnt = (build:(q:any)=>any) => build(sb.from("orders").select("id",{count:"exact",head:true})).then((r:any)=>r.count||0);
    const [printedN, packedNonAdmin, packedAdmin, cancelled, notPackedOrders] = await Promise.all([
      cnt((q:any)=>q.gte("printed_at",dayStart).lte("printed_at",dayEnd)),
      cnt((q:any)=>q.gte("packed_at",dayStart).lte("packed_at",dayEnd).neq("sale_channel",1)),
      cnt((q:any)=>q.gte("printed_at",dayStart).lte("printed_at",dayEnd).eq("sale_channel",1).in("status",[40,43,59,60,61,71,72,74])),
      cnt((q:any)=>q.gte("printed_at",dayStart).lte("printed_at",dayEnd).in("status",[58,63,64])),
      fetchAll(sb, "orders", "id,status", (q:any)=>q.gte("printed_at",dayStart).lte("printed_at",dayEnd).not("status","in","(40,43,59,60,61,71,72,74,58,63,64)")),
    ]);
    const reasonLines = formatUnpackedReasonLines(await fetchUnpackedReasonBreakdown(sb, notPackedOrders, today));
    return `Hôm nay ${today}: đã đóng gói ${packedNonAdmin + packedAdmin}, chưa đóng gói cần trả về ${notPackedOrders.length}, bị hủy ${cancelled}, đã in ${printedN}${reasonLines.length ? `\nLý do chưa đóng gói:\n${reasonLines.join("\n")}` : ""}`;
  }
  if (name === "thieu_hang") {
    const alloc = await allocation(sb);
    const cutoff = Date.now()-15*24*3600*1000; const agg = new Map<string,{missing:number,orders:number}>();
    for (const o of [...(alloc?.holding||[]),...(alloc?.outOfStock||[])]) {
      if (new Date(o.created_at).getTime()>cutoff) continue;
      for (const i of (o.debug_shortItems||[])) { const c=agg.get(i.name)||{missing:0,orders:0}; c.missing+=Number(i.missing)||0; c.orders++; agg.set(i.name,c); }
    }
    const sorted=[...agg.entries()].sort((a,b)=>b[1].missing-a[1].missing).slice(0,20);
    return sorted.length?sorted.map(([n,v])=>`${n}: thiếu ${v.missing}, ${v.orders} đơn chờ`).join("\n"):"Không có đơn nào quá 15 ngày còn thiếu hàng";
  }
  if (name === "printable_count") {
    const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/nhanh-order-actions`, { method:"POST", headers:{apikey:Deno.env.get("SUPABASE_ANON_KEY")||"",Authorization:`Bearer ${Deno.env.get("SUPABASE_ANON_KEY")||""}`,"Content-Type":"application/json"}, body: JSON.stringify({action:"previewPrintRequest",secret:Deno.env.get("PRINT_REQUEST_SECRET")||"",channel:"both",limit:null,carrier:null,untilDate:null}) });
    const p = await r.json().catch(()=>null);
    return p?.success ? `Đơn đủ hàng để in: Shopee ${p.counts?.shopee||0}, TikTok ${p.counts?.tiktok||0}, tổng ${p.counts?.total||0}` : "Không đếm được đơn đủ hàng lúc này";
  }
  if (name === "query_database") {
    const { data: rows, error } = await sb.rpc("ai_readonly_sql", { q: sanitizeAiSql(String(args?.sql || "")) });
    if (error) throw new Error("Truy vấn lỗi: " + error.message);
    return JSON.stringify(rows).slice(0, 12000);
  }
  throw new Error(`Tool không tồn tại: ${name}`);
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const sb = admin();
  const body = await req.json().catch(() => ({}));
  const id = body.id ?? null;
  const rpcError = (code: number, message: string) => json({ jsonrpc: "2.0", id, error: { code, message } });
  try {
    const secret = await mcpSecret(sb);
    if (!secret || req.headers.get("x-mcp-secret") !== secret) return rpcError(-32001, "Sai hoặc thiếu x-mcp-secret");
    const method = String(body.method || "");
    if (method === "initialize") {
      return json({ jsonrpc: "2.0", id, result: { protocolVersion: body.params?.protocolVersion || "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "awsamelie-wms", version: "1.0.0" } } });
    }
    if (method === "notifications/initialized" || method.startsWith("notifications/")) return new Response(null, { status: 202, headers: cors });
    if (method === "ping") return json({ jsonrpc: "2.0", id, result: {} });
    if (method === "tools/list") return json({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    if (method === "tools/call") {
      const name = String(body.params?.name || "");
      const args = body.params?.arguments || {};
      try {
        const text = await callTool(sb, name, args);
        return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], isError: false } });
      } catch (e) {
        return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: String((e as Error).message || e) }], isError: true } });
      }
    }
    return rpcError(-32601, `Method không hỗ trợ: ${method}`);
  } catch (e) {
    return rpcError(-32603, String((e as Error).message || e));
  }
});
