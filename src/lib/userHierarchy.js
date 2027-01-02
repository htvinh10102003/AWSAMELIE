// Cấp bậc quản lý tài khoản WMS.
//
// Nguyên tắc chốt ở backend (Edge manage-users), frontend chỉ dùng cùng
// logic này để khóa nút cho khớp:
// - Owner (5) > Manager (4) > Super Admin (3) > Admin (2) > Staff (1).
// - Chỉ thao tác quản trị lên tài khoản cấp thấp hơn mình.
// - Tự sửa hồ sơ/avatar và xem chi tiết của chính mình được phép.
// - Không tự xóa/khóa/đá/gửi lại mời cho chính mình qua màn quản trị.
// - Super Owner là khiên riêng: tài khoản khác, kể cả Owner khác, không
//   thao tác lên Super Owner; Super Owner tự sửa hồ sơ của mình được.
// - Vai trò lạ/thiếu vai trò ở target được coi là cấp rất cao (99) để chỉ
//   Owner xử lý, tránh Admin/Manager chạm vào tài khoản chưa rõ cấp bậc.

import { getRole, isOwnerUser, SUPER_OWNER_EMAIL } from './permissions.js';

export const USER_ROLE_RANK = {
  owner: 5,
  manager: 4,
  super_admin: 3,
  admin: 2,
  user: 1,
};

export const USER_PROFILE_ACTIONS = ['update_info', 'avatar_upload_url', 'remove_avatar', 'detail'];
export const USER_ADMIN_ACTIONS = ['delete', 'kick', 'ban', 'unban', 'resend_invite'];
export const USER_MANAGE_ACTIONS = [...USER_PROFILE_ACTIONS, ...USER_ADMIN_ACTIONS];

export function isSuperOwnerUser(user) {
  return String(user?.email || '').trim().toLowerCase() === SUPER_OWNER_EMAIL;
}

export function userRoleRank(user) {
  if (isOwnerUser(user)) return USER_ROLE_RANK.owner;
  return USER_ROLE_RANK[getRole(user)] ?? 99;
}

export function actorRoleRank(user) {
  if (isOwnerUser(user)) return USER_ROLE_RANK.owner;
  return USER_ROLE_RANK[getRole(user)] ?? 0;
}

export function canManageUserTarget(actor, target, { allowSelf = false } = {}) {
  if (!actor?.id || !target?.id) return false;
  if (actor.id === target.id) return allowSelf === true;
  if (isSuperOwnerUser(target)) return false;
  if (isOwnerUser(actor)) return true;
  if (isOwnerUser(target)) return false;
  return actorRoleRank(actor) > userRoleRank(target);
}

export function canPerformUserManageAction(actor, target, action) {
  if (!USER_MANAGE_ACTIONS.includes(action)) return false;
  return canManageUserTarget(actor, target, {
    allowSelf: USER_PROFILE_ACTIONS.includes(action),
  });
}

export function requiredPermissionForUserManageAction(action) {
  if (action === 'resend_invite') return 'users.create';
  if (USER_MANAGE_ACTIONS.includes(action)) return 'users.manage_accounts';
  return null;
}
