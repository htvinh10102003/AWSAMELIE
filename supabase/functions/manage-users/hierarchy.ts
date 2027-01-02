// Mirror của src/lib/userHierarchy.js cho Edge manage-users.
// Backend là chốt cuối: chỉ quản trị tài khoản cấp thấp hơn; tự sửa hồ sơ
// được phép; Super Owner không bị tài khoản khác thao tác lên.

export const SUPER_OWNER_EMAIL = 'contact.hotavinh@gmail.com';

export type HierarchyUser = {
  id?: string | null;
  email?: string | null;
  app_metadata?: Record<string, unknown> | null;
};

export const USER_ROLE_RANK: Record<string, number> = {
  owner: 5,
  manager: 4,
  super_admin: 3,
  admin: 2,
  user: 1,
};

export const USER_PROFILE_ACTIONS = ['update_info', 'avatar_upload_url', 'remove_avatar', 'detail'];
export const USER_ADMIN_ACTIONS = ['delete', 'kick', 'ban', 'unban', 'resend_invite'];
export const USER_MANAGE_ACTIONS = [...USER_PROFILE_ACTIONS, ...USER_ADMIN_ACTIONS];

function roleOf(user: HierarchyUser | null | undefined): string | null {
  const role = user?.app_metadata?.['role'];
  return typeof role === 'string' && role in USER_ROLE_RANK ? role : null;
}

export function isOwnerHierarchyUser(user: HierarchyUser | null | undefined): boolean {
  if (!user) return false;
  return String(user.email || '').trim().toLowerCase() === SUPER_OWNER_EMAIL || roleOf(user) === 'owner';
}

export function isSuperOwnerUser(user: HierarchyUser | null | undefined): boolean {
  return String(user?.email || '').trim().toLowerCase() === SUPER_OWNER_EMAIL;
}

export function userRoleRank(user: HierarchyUser | null | undefined): number {
  if (isOwnerHierarchyUser(user)) return USER_ROLE_RANK.owner;
  return USER_ROLE_RANK[roleOf(user) || ''] ?? 99;
}

export function actorRoleRank(user: HierarchyUser | null | undefined): number {
  if (isOwnerHierarchyUser(user)) return USER_ROLE_RANK.owner;
  return USER_ROLE_RANK[roleOf(user) || ''] ?? 0;
}

export function canManageUserTarget(
  actor: HierarchyUser | null | undefined,
  target: HierarchyUser | null | undefined,
  options: { allowSelf?: boolean } = {},
): boolean {
  if (!actor?.id || !target?.id) return false;
  if (actor.id === target.id) return options.allowSelf === true;
  if (isSuperOwnerUser(target)) return false;
  if (isOwnerHierarchyUser(actor)) return true;
  if (isOwnerHierarchyUser(target)) return false;
  return actorRoleRank(actor) > userRoleRank(target);
}

export function canPerformUserManageAction(
  actor: HierarchyUser | null | undefined,
  target: HierarchyUser | null | undefined,
  action: string,
): boolean {
  if (!USER_MANAGE_ACTIONS.includes(action)) return false;
  return canManageUserTarget(actor, target, {
    allowSelf: USER_PROFILE_ACTIONS.includes(action),
  });
}

export function requiredPermissionForUserManageAction(action: string): string | null {
  if (action === 'resend_invite') return 'users.create';
  if (USER_MANAGE_ACTIONS.includes(action)) return 'users.manage_accounts';
  return null;
}
