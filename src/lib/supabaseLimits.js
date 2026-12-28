export const SUPABASE_LIMIT_KEYS = [
  'supabase_plan',
  'supabase_disk_limit_mb',
  'supabase_disk_included_mb',
  'supabase_disk_provisioned_mb',
  'supabase_limits_checked_at',
];

export const SUPABASE_LIMIT_STALE_MS = 48 * 60 * 60 * 1000;

export function parseSupabaseLimits(rows) {
  const map = Object.fromEntries((rows || []).map((row) => [row.key, row.value]));
  const limitMb = Number(map.supabase_disk_included_mb || map.supabase_disk_limit_mb);
  const provisionedMb = Number(map.supabase_disk_provisioned_mb);
  const checkedAt = map.supabase_limits_checked_at || '';
  const checkedMs = Date.parse(checkedAt);
  return {
    plan: String(map.supabase_plan || '').trim().toLowerCase() || null,
    limitMb: Number.isFinite(limitMb) && limitMb > 0 ? Math.round(limitMb) : null,
    includedMb: Number.isFinite(limitMb) && limitMb > 0 ? Math.round(limitMb) : null,
    provisionedMb: Number.isFinite(provisionedMb) && provisionedMb > 0 ? Math.round(provisionedMb) : null,
    checkedAt: Number.isFinite(checkedMs) ? checkedAt : null,
    checkedMs: Number.isFinite(checkedMs) ? checkedMs : null,
  };
}

export function formatLimitMb(limitMb) {
  if (!limitMb) return '';
  return limitMb >= 1024
    ? `${Number((limitMb / 1024).toFixed(limitMb % 1024 === 0 ? 0 : 1))}GB`
    : `${limitMb}MB`;
}

export function describeDbUsage(sizeMb, limits, nowMs = Date.now()) {
  const size = Number(sizeMb);
  const safeSize = Number.isFinite(size) && size >= 0 ? Math.round(size) : null;
  if (safeSize === null) return { text: 'chưa đọc được', warning: false, stale: true, percent: null };
  if (!limits?.limitMb) {
    return {
      text: `${safeSize}MB · chưa đồng bộ giới hạn Supabase`,
      warning: true,
      stale: true,
      percent: null,
    };
  }
  const percent = Math.round((safeSize / limits.limitMb) * 100);
  const stale = !limits.checkedMs || nowMs - limits.checkedMs > SUPABASE_LIMIT_STALE_MS;
  const plan = limits.plan ? `, ${limits.plan === 'free' ? 'Free' : limits.plan === 'pro' ? 'Pro' : limits.plan}` : '';
  const provisioned = limits.provisionedMb && limits.provisionedMb !== limits.limitMb ? ` · disk cấp phát ${formatLimitMb(limits.provisionedMb)}` : '';
  const overage = safeSize > limits.limitMb ? ' · đã vượt included, có thể phát sinh phí' : '';
  return {
    text: `${safeSize}MB/${formatLimitMb(limits.limitMb)} included (${percent}%${plan})${provisioned}${overage}${stale ? ' · giới hạn chưa cập nhật gần đây' : ''}`,
    warning: percent >= 80 || stale,
    stale,
    percent,
    warningMb: Math.round(limits.limitMb * 0.8),
  };
}
