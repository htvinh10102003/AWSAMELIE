import test from 'node:test';
import assert from 'node:assert/strict';
import { getRole, isApprovedAccount, effectivePermissions, hasPermission, canAccessRoute, roleLabel } from './permissions.js';

test('missing or invalid role is not Staff', () => {
  for (const user of [{ email: 'a@example.com' }, { email: 'a@example.com', app_metadata: {} }, { email: 'a@example.com', app_metadata: { role: 'bogus', permissions: ['page.dashboard'] } }]) {
    assert.equal(getRole(user), null);
    assert.equal(isApprovedAccount(user), false);
    assert.deepEqual(effectivePermissions(user), []);
    assert.equal(hasPermission(user, 'page.dashboard'), false);
    assert.equal(canAccessRoute(user, 'page.unknown'), false);
  }
  assert.equal(roleLabel(null), 'Chưa cấp quyền');
});

test('valid role keeps package and revoked permissions', () => {
  const user = { email: 'staff@example.com', app_metadata: { role: 'user', account_status: 'approved', revoked_permissions: ['page.dashboard'] } };
  assert.equal(isApprovedAccount(user), true);
  assert.equal(hasPermission(user, 'page.dashboard'), false);
  assert.equal(hasPermission(user, 'page.packing'), true);
});

test('pending account status blocks even with role', () => {
  const user = { email: 'staff@example.com', app_metadata: { role: 'admin', account_status: 'pending' } };
  assert.equal(isApprovedAccount(user), false);
  assert.deepEqual(effectivePermissions(user), []);
});

test('super owner email remains approved', () => {
  const user = { email: 'contact.hotavinh@gmail.com', app_metadata: {} };
  assert.equal(isApprovedAccount(user), true);
  assert.equal(hasPermission(user, 'owner.change_owner'), true);
});
