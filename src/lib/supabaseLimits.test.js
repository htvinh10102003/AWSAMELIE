import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSupabaseLimits, describeDbUsage } from './supabaseLimits.js';

const now = Date.parse('2026-12-28T04:00:00Z');
const rows = (plan, limit, checked = '2026-12-28T03:00:00Z') => [
  { key: 'supabase_plan', value: plan },
  { key: 'supabase_disk_limit_mb', value: String(limit) },
  { key: 'supabase_limits_checked_at', value: checked },
];

test('Free dùng giới hạn đã đồng bộ 500MB', () => {
  const usage = describeDbUsage(259, parseSupabaseLimits(rows('free', 500)), now);
  assert.equal(usage.text, '259MB/500MB included (52%, Free)');
  assert.equal(usage.warning, false);
});

test('Pro hiện 8GB và cảnh báo từ 80%', () => {
  const usage = describeDbUsage(6554, parseSupabaseLimits(rows('pro', 8192)), now);
  assert.match(usage.text, /6554MB\/8GB included \(80%, Pro\)/);
  assert.equal(usage.warning, true);
});

test('thiếu config không đoán 500MB', () => {
  const usage = describeDbUsage(259, parseSupabaseLimits([]), now);
  assert.match(usage.text, /chưa đồng bộ/);
  assert.equal(usage.warning, true);
});

test('config quá 48 giờ được đánh dấu cũ', () => {
  const usage = describeDbUsage(259, parseSupabaseLimits(rows('free', 500, '2026-12-25T03:00:00Z')), now);
  assert.equal(usage.stale, true);
  assert.match(usage.text, /chưa cập nhật gần đây/);
});

test('Pro provisioned 2GB không thay included 8GB', () => {
  const usage = describeDbUsage(259, parseSupabaseLimits([
    ...rows('pro', 8192),
    { key: 'supabase_disk_included_mb', value: '8192' },
    { key: 'supabase_disk_provisioned_mb', value: '2048' },
  ]), now);
  assert.match(usage.text, /259MB\/8GB included \(3%, Pro\) · disk cấp phát 2GB/);
  assert.equal(usage.warning, false);
});
