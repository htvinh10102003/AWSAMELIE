import { useEffect, useState } from 'react';
import { supabase } from './supabase';
import { UNPACKED_REASONS, isAfterVn1630, isUnpackedReturnOrder, unpackedReasonBreakdown, vnDateKey } from './unpackedReasons';

const PAGE = 1000;
async function fetchAllOrders(dateKey) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from('orders')
      .select('id,ecom_order_id,carrier_code,status,sale_channel,printed_at')
      .gte('printed_at', `${dateKey}T00:00:00+07:00`)
      .lte('printed_at', `${dateKey}T23:59:59+07:00`)
      .order('printed_at', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return rows.filter(isUnpackedReturnOrder);
}

export async function fetchUnpackedReasonState(dateKey = vnDateKey()) {
  const orders = await fetchAllOrders(dateKey);
  const ids = orders.map((o) => String(o.id));
  const productsByOrder = new Map(ids.map((id) => [id, []]));
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase.from('order_products')
      .select('order_id,product_code,product_name,quantity')
      .in('order_id', ids.slice(i, i + 200));
    if (error) throw error;
    for (const p of data || []) productsByOrder.get(String(p.order_id))?.push(p);
  }
  let reasons = [];
  let reasonError = '';
  let catalog = UNPACKED_REASONS.map((r, i) => ({ ...r, sort_order: (i + 1) * 10, is_active: true }));
  const catalogResult = await supabase.from('order_unpacked_reason_catalog')
    .select('code,label,sort_order,is_active')
    .order('sort_order', { ascending: true });
  if (!catalogResult.error && catalogResult.data?.length) catalog = catalogResult.data;
  const { data, error } = await supabase.from('order_unpacked_reasons')
    .select('operation_date,order_id,reason_code,reason_label_snapshot,filled_by_email,filled_by_name,updated_at')
    .eq('operation_date', dateKey);
  if (error) {
    // Migration catalog chưa chạy: cột snapshot chưa có, đọc bản cũ.
    const fallback = await supabase.from('order_unpacked_reasons')
      .select('operation_date,order_id,reason_code,filled_by_email,filled_by_name,updated_at')
      .eq('operation_date', dateKey);
    if (fallback.error) reasonError = fallback.error.message || 'Chưa đọc được lý do đã điền.';
    else reasons = fallback.data || [];
  } else reasons = data || [];
  return {
    dateKey,
    orders: orders.map((o) => ({ ...o, order_products: productsByOrder.get(String(o.id)) || [] })),
    reasons,
    catalog,
    reasonError,
  };
}

export function useUnpackedReasonReminder(enabled) {
  const [unfilled, setUnfilled] = useState(0);
  const [active, setActive] = useState(false);
  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    const tick = async () => {
      const after = isAfterVn1630();
      if (!alive) return;
      setActive(after);
      if (!after) { setUnfilled(0); return; }
      try {
        const state = await fetchUnpackedReasonState();
        if (alive) setUnfilled(unpackedReasonBreakdown(state.orders, state.reasons, state.catalog).unfilled);
      } catch { if (alive) setUnfilled(0); }
    };
    tick();
    const id = setInterval(tick, 60000);
    return () => { alive = false; clearInterval(id); };
  }, [enabled]);
  return { active: enabled && active, unfilled: enabled ? unfilled : 0 };
}

