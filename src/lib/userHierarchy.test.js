import test from 'node:test';
import assert from 'node:assert/strict';
import {
  USER_ADMIN_ACTIONS,
  USER_PROFILE_ACTIONS,
  canPerformUserManageAction,
  requiredPermissionForUserManageAction,
} from './userHierarchy.js';
import {
  canPerformUserManageAction as canPerformEdge,
  requiredPermissionForUserManageAction as requiredPermissionEdge,
} from '../../supabase/functions/manage-users/hierarchy.ts';

const roles = ['owner', 'manager', 'super_admin', 'admin', 'user'];
const rank = { owner: 5, manager: 4, super_admin: 3, admin: 2, user: 1 };
const makeUser = (role, suffix = '') => ({
  id: `${role}${suffix}`,
  email: `${role}${suffix}@example.com`,
  app_metadata: { role, account_status: 'approved' },
});
const superOwner = {
  id: 'super-owner',
  email: 'contact.hotavinh@gmail.com',
  app_metadata: { role: 'owner', account_status: 'approved' },
};

test('actor-target hierarchy matrix for profile and admin actions', () => {
  for (const actorRole of roles) {
    for (const targetRole of roles) {
      const actor = makeUser(actorRole, '-actor');
      const target = makeUser(targetRole, '-target');
      const expected = actorRole === 'owner' || rank[actorRole] > rank[targetRole];
      for (const action of [...USER_PROFILE_ACTIONS, ...USER_ADMIN_ACTIONS]) {
        assert.equal(
          canPerformUserManageAction(actor, target, action),
          expected,
          `${actorRole} -> ${targetRole} ${action}`,
        );
        assert.equal(canPerformEdge(actor, target, action), expected, `edge ${actorRole} -> ${targetRole} ${action}`);
      }
    }
  }
});

test('self can edit profile/detail/avatar but cannot administer self', () => {
  for (const role of roles) {
    const self = makeUser(role);
    for (const action of USER_PROFILE_ACTIONS) {
      assert.equal(canPerformUserManageAction(self, self, action), true, `${role} self ${action}`);
      assert.equal(canPerformEdge(self, self, action), true, `edge ${role} self ${action}`);
    }
    for (const action of USER_ADMIN_ACTIONS) {
      assert.equal(canPerformUserManageAction(self, self, action), false, `${role} self ${action}`);
      assert.equal(canPerformEdge(self, self, action), false, `edge ${role} self ${action}`);
    }
  }
});

test('Super Owner shield blocks every other actor, including another Owner', () => {
  for (const actorRole of roles) {
    const actor = makeUser(actorRole, '-actor');
    for (const action of [...USER_PROFILE_ACTIONS, ...USER_ADMIN_ACTIONS]) {
      assert.equal(canPerformUserManageAction(actor, superOwner, action), false, `${actorRole} -> super ${action}`);
      assert.equal(canPerformEdge(actor, superOwner, action), false, `edge ${actorRole} -> super ${action}`);
    }
  }
  for (const action of USER_PROFILE_ACTIONS) {
    assert.equal(canPerformUserManageAction(superOwner, superOwner, action), true, `super self ${action}`);
  }
  for (const action of USER_ADMIN_ACTIONS) {
    assert.equal(canPerformUserManageAction(superOwner, superOwner, action), false, `super self ${action}`);
  }
});

test('Owner can manage another Owner, non-Owner cannot touch Owner', () => {
  const owner = makeUser('owner', '-actor');
  const otherOwner = makeUser('owner', '-target');
  for (const action of [...USER_PROFILE_ACTIONS, ...USER_ADMIN_ACTIONS]) {
    assert.equal(canPerformUserManageAction(owner, otherOwner, action), true, action);
    assert.equal(canPerformEdge(owner, otherOwner, action), true, `edge ${action}`);
  }
});

test('unknown-role target is Owner-only; unknown-role actor manages nobody', () => {
  const unknownTarget = { id: 'unknown-target', email: 'unknown@example.com', app_metadata: {} };
  const unknownActor = { id: 'unknown-actor', email: 'actor@example.com', app_metadata: {} };
  for (const action of [...USER_PROFILE_ACTIONS, ...USER_ADMIN_ACTIONS]) {
    assert.equal(canPerformUserManageAction(makeUser('owner'), unknownTarget, action), true, action);
    assert.equal(canPerformUserManageAction(makeUser('manager'), unknownTarget, action), false, action);
    assert.equal(canPerformUserManageAction(unknownActor, makeUser('user'), action), false, action);
    assert.equal(canPerformEdge(makeUser('manager'), unknownTarget, action), false, `edge ${action}`);
  }
});

test('required permissions stay aligned between frontend and Edge', () => {
  for (const action of [...USER_PROFILE_ACTIONS, ...USER_ADMIN_ACTIONS]) {
    assert.equal(requiredPermissionForUserManageAction(action), requiredPermissionEdge(action), action);
  }
  assert.equal(requiredPermissionForUserManageAction('resend_invite'), 'users.create');
  assert.equal(requiredPermissionForUserManageAction('update_info'), 'users.manage_accounts');
  assert.equal(requiredPermissionForUserManageAction('remove_avatar'), 'users.manage_accounts');
});
