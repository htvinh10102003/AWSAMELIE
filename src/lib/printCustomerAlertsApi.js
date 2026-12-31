// Kiểm tra cảnh báo khách/SĐT trước khi in (web/mobile dùng chung).
// FAIL-CLOSED: không tải được rule hoặc dữ liệu khách của đơn sắp in
// thì ném lỗi — caller phải dừng in, không khẳng định an toàn.
import { supabase } from './supabase';
import { appAlert, appConfirm } from '../components/AppDialog';
import { matchPrintCustomerAlerts, formatPrintAlertMessage, ruleReminds } from './printCustomerAlerts';

const ORDER_SELECT = [
  'id', 'sale_channel', 'ecom_order_id', 'carrier_code',
  'customer_name', 'customer_phone', 'description', 'private_description',
  'raw_name:raw_data->data->shippingAddress->>name',
  'raw_phone:raw_data->data->shippingAddress->>mobile',
  'raw_name2:raw_data->shippingAddress->>name',
  'raw_phone2:raw_data->shippingAddress->>mobile',
].join(', ');

export async function fetchEnabledAlertRules() {
  const { data, error } = await supabase
    .from('print_customer_alerts')
    .select('id, customer_name, normalized_name, phone, normalized_phone, note, action, bill_note_mode, bill_note_text, bill_note_marker, bill_note_template, bill_note_html, bill_note_style, bill_note_position, channels, enabled')
    .eq('enabled', true);
  if (error) throw new Error(`Không tải được danh sách cảnh báo khách: ${error.message}`);
  return data || [];
}

// Trả { groups, orders } — groups rỗng nghĩa là đã kiểm tra xong và
// không có khớp. Ném lỗi khi không kiểm tra được (fail-closed).
export async function checkPrintCustomerAlerts(orderIds) {
  const ids = [...new Set((orderIds || []).map((v) => String(v)).filter(Boolean))];
  if (ids.length === 0) return { groups: [], orders: [] };
  const rules = await fetchEnabledAlertRules();
  if (rules.length === 0) return { groups: [], orders: [] };
  const orders = [];
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase.from('orders')
      .select(ORDER_SELECT)
      .in('id', ids.slice(i, i + 200));
    if (error) throw new Error(`Không tải được thông tin khách của đơn sắp in: ${error.message}`);
    orders.push(...(data || []));
  }
  const found = new Set(orders.map((o) => String(o.id)));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length) {
    throw new Error(`Không tìm thấy ${missing.length} đơn trong hệ thống để kiểm tra cảnh báo khách (${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}).`);
  }
  return { groups: matchPrintCustomerAlerts(orders, rules), orders };
}

// Cổng xác nhận dùng ở mọi cửa in: true = in tiếp, false = hủy/lỗi.
// Không khớp -> true ngay. Có khớp -> 1 hộp gộp. Lỗi kiểm tra -> báo
// lỗi + false (dừng in, cho thử lại bằng cách bấm in lại).
export async function confirmPrintCustomerAlerts(orderIds) {
  let groups;
  try {
    ({ groups } = await checkPrintCustomerAlerts(orderIds));
  } catch (e) {
    await appAlert(`Không kiểm tra được cảnh báo khách/SĐT nên chưa in để tránh sót ghi chú. ${e.message || e} Thử lại sau ít phút; nếu vẫn lỗi, báo quản trị kiểm tra bảng cảnh báo in.`);
    return false;
  }
  const remindGroups = groups.filter((g) => ruleReminds(g.rule));
  if (!remindGroups.length) return true;
  return appConfirm(formatPrintAlertMessage(remindGroups), {
    title: 'Cảnh báo khách khi in',
    confirmLabel: 'Đã đọc, tiếp tục in',
    cancelLabel: 'Hủy in',
  });
}
