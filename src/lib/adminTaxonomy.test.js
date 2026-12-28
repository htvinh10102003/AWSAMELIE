import test from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN_GROUPS, normalizeAdminLocation } from './adminTaxonomy.js';

test('taxonomy has seven unique groups and subsections', () => {
  assert.equal(ADMIN_GROUPS.length, 7);
  assert.equal(new Set(ADMIN_GROUPS.map((g) => g.id)).size, 7);
  for (const group of ADMIN_GROUPS) {
    assert.equal(new Set(group.subs.map(([id]) => id)).size, group.subs.length, group.id);
  }
});

test('legacy Admin URLs normalize to the new taxonomy', () => {
  assert.deepEqual(normalizeAdminLocation('configs'), { tab: 'connect', sub: 'nhanh' });
  assert.deepEqual(normalizeAdminLocation('users_management'), { tab: 'users', sub: 'accounts' });
  assert.deepEqual(normalizeAdminLocation('profile'), { tab: 'users', sub: 'profile' });
  assert.deepEqual(normalizeAdminLocation('action_logs'), { tab: 'monitor', sub: 'logs' });
  assert.deepEqual(normalizeAdminLocation('webhook'), { tab: 'monitor', sub: 'webhook' });
  assert.deepEqual(normalizeAdminLocation('notifications'), { tab: 'notifications', sub: 'banner' });
  assert.deepEqual(normalizeAdminLocation('bots', 'reports'), { tab: 'bots', sub: 'reports' });
  assert.deepEqual(normalizeAdminLocation('unknown', 'x'), { tab: 'overview', sub: '' });
});
