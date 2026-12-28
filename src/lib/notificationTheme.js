import { supabase } from './supabase';
import { TET_DEFAULTS } from './tetConfig';

export const NOTIFICATION_THEME_KEYS = [
  'global_banner', 'global_notification', 'tet_theme_enabled', 'tet_date',
  'tet_year_label', 'tet_can_chi', 'christmas_theme_enabled',
];

export const DEFAULT_BANNER = { enabled: false, type: 'info', content: '', speed: 15 };
export const DEFAULT_POPUP = { enabled: false, type: 'info', title: '', content: '' };

function parseJson(value, fallback) {
  if (!value) return { ...fallback };
  if (typeof value === 'object') return { ...fallback, ...value };
  try { return { ...fallback, ...JSON.parse(value) }; } catch { return { ...fallback }; }
}

export function parseNotificationTheme(rows = []) {
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return {
    banner: parseJson(map.global_banner, DEFAULT_BANNER),
    popup: parseJson(map.global_notification, DEFAULT_POPUP),
    tet: {
      enabled: map.tet_theme_enabled === 'true',
      date: map.tet_date || TET_DEFAULTS.date,
      yearLabel: map.tet_year_label || TET_DEFAULTS.yearLabel,
      canChi: map.tet_can_chi || TET_DEFAULTS.canChi,
    },
    christmasEnabled: map.christmas_theme_enabled === 'true',
  };
}

export async function loadNotificationTheme() {
  const { data, error } = await supabase.from('system_configs')
    .select('key, value').in('key', NOTIFICATION_THEME_KEYS);
  if (error) throw error;
  return parseNotificationTheme(data || []);
}

async function saveRows(rows) {
  const { error } = await supabase.from('system_configs').upsert(rows, { onConflict: 'key' });
  if (error) throw error;
}

export const saveBanner = (banner) => saveRows([
  { key: 'global_banner', value: JSON.stringify(banner) },
]);

export const savePopup = (popup) => saveRows([
  { key: 'global_notification', value: JSON.stringify({ ...popup, id: Date.now() }) },
]);

export const saveTetTheme = (tet) => saveRows([
  { key: 'tet_theme_enabled', value: tet.enabled ? 'true' : 'false' },
  { key: 'tet_date', value: tet.date },
  { key: 'tet_year_label', value: tet.yearLabel },
  { key: 'tet_can_chi', value: tet.canChi },
]);

export const saveChristmasTheme = (enabled) => saveRows([
  { key: 'christmas_theme_enabled', value: enabled ? 'true' : 'false' },
]);
