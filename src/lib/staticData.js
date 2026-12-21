import { supabase } from './supabase';

// Proxy cho data cung (KPI/nhan su/lich ca) da tach sang DB-BOT.
// Giu shape query builder toi thieu ma cac trang dang dung; server
// (zalo-notify action static_data) kiem dang nhap + quyen ghi va tu
// dinh tuyen DB-BOT/DB chinh theo co bot_db_split_flags.
class StaticQuery {
  constructor(table) {
    this.payload = { action: 'static_data', table, op: 'select', columns: '*', filters: [], orders: [] };
  }
  select(columns = '*') { if (this.payload.op === 'select') this.payload.columns = columns; return this; }
  eq(column, value) { this.payload.filters.push({ op: 'eq', column, value }); return this; }
  neq(column, value) { this.payload.filters.push({ op: 'neq', column, value }); return this; }
  gte(column, value) { this.payload.filters.push({ op: 'gte', column, value }); return this; }
  lte(column, value) { this.payload.filters.push({ op: 'lte', column, value }); return this; }
  in(column, value) { this.payload.filters.push({ op: 'in', column, value }); return this; }
  or(value) { this.payload.filters.push({ op: 'or', value }); return this; }
  not(column, operator, value) { this.payload.filters.push({ op: 'not', column, operator, value }); return this; }
  order(column, options = {}) { this.payload.orders.push({ column, ascending: options.ascending !== false }); return this; }
  limit(value) { this.payload.limit = value; return this; }
  range(from, to) { this.payload.range = [from, to]; return this; }
  insert(rows) { this.payload.op = 'insert'; this.payload.rows = Array.isArray(rows) ? rows : [rows]; return this; }
  update(values) { this.payload.op = 'update'; this.payload.values = values; return this; }
  delete() { this.payload.op = 'delete'; return this; }
  upsert(rows, options = {}) {
    this.payload.op = 'upsert';
    this.payload.rows = Array.isArray(rows) ? rows : [rows];
    this.payload.onConflict = options.onConflict || '';
    return this;
  }
  async run() {
    const { data, error } = await supabase.functions.invoke('zalo-notify', { body: this.payload });
    if (error) return { data: null, error };
    if (!data?.success) return { data: null, error: new Error(data?.message || 'Lỗi dữ liệu KPI/nhân sự') };
    return { data: data.data ?? null, error: null };
  }
  then(resolve, reject) { return this.run().then(resolve, reject); }
}

export const staticData = {
  from(table) { return new StaticQuery(table); },
};
