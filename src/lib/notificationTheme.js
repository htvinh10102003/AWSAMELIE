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
  const map = Object.fromEntries(rows.map((r) => [r.config_key, r.config_value]));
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
    .select('config_key, config_value').in('config_key', NOTIFICATION_THEME_KEYS);
  if (error) throw error;
  return parseNotificationTheme(data || []);
}

async function saveRows(rows) {
  const { error } = await supabase.from('system_configs').upsert(rows, { onConflict: 'config_key' });
  if (error) throw error;
}

export const saveBanner = (banner) => saveRows([
  { config_key: 'global_banner', config_value: JSON.stringify(banner) },
]);

export const savePopup = (popup) => saveRows([
  { config_key: 'global_notification', config_value: JSON.stringify({ ...popup, id: Date.now() }) },
]);

export const saveTetTheme = (tet) => saveRows([
  { config_key: 'tet_theme_enabled', config_value: tet.enabled ? 'true' : 'false' },
  { config_key: 'tet_date', config_value: tet.date },
  { config_key: 'tet_year_label', config_value: tet.yearLabel },
  { config_key: 'tet_can_chi', config_value: tet.canChi },
]);

export const saveChristmasTheme = (enabled) => saveRows([
  { config_key: 'christmas_theme_enabled', config_value: enabled ? 'true' : 'false' },
]);
