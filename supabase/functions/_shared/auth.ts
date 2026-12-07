// ============================================================================
// AUTH HELPERS DUNG CHUNG CHO EDGE FUNCTIONS (Supabase / Deno).
// - Khong dung API chi co tren Deno, ngoai client Supabase duoc truyen vao
//   (supabaseAdmin) — cac ham chi goi client.auth.getUser / client.from.
// - Cac ham require* tra ve Response loi (401/403) thay vi throw, de edge
//   chi can: const gate = await requirePermission(...); if (gate instanceof
//   Response) return gate;
//
// NOTE TRIỂN KHAI (Dashboard single-file deploys): giong
// _shared/permissions.ts — khi deploy 1 edge len Dashboard duoi dang 1 file
// don le, copy nguyen van noi dung file nay vao dau file edge do (sau
// import serve/createClient) va xoa dong import _shared. Khong sua logic.
// ============================================================================

import { getRole, hasPermission, isOwnerUser } from './permissions.ts';

// Kieu user toi thieu ma cac helper can (khop AppUser ben permissions.ts).
export type EdgeUser = {
  id: string;
  email?: string | null;
  app_metadata?: Record<string, unknown> | null;
};

// Lay IP that cua nguoi goi (de ghi log tu choi). x-forwarded-for co the
// la chuoi "ip1, ip2, ..." — lay phan tu dau tien.
export function getClientIp(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for') || '';
  const first = forwarded.split(',')[0]?.trim();
  if (first) return first;
  return req.headers.get('x-real-ip')?.trim() || '';
}

// Doc JWT Bearer -> user, null khi thieu/sai/het han token.
export async function getUserFromReq(
  req: Request,
  supabaseAdmin: any,
): Promise<EdgeUser | null> {
  try {
    const authHeader = req.headers.get('Authorization') ?? '';
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!token) return null;
    const { data: { user }, error } = await supabaseAdmin.auth.getUser(token);
    if (error || !user) return null;
    return user as EdgeUser;
  } catch (_e) {
    return null;
  }
}

// Ghi log tu choi quyen (best-effort — khong bao gio throw, khong bao gio
// lam hong request chinh). Bang admin_action_logs phai co san (da co tu
// truoc trong du an).
export async function logDenied(
  client: any,
  opts: { user: EdgeUser | null; action: string; ip?: string; detail?: string },
): Promise<void> {
  try {
    await client.from('admin_action_logs').insert({
      user_id: opts.user?.id ?? null,
      user_email: opts.user?.email ?? null,
      action: opts.action,
      target_type: 'permission',
      details: { action: opts.action, ip: opts.ip || '', detail: opts.detail || '' },
      result: 'denied',
    });
  } catch (_e) {
    // Ghi log that bai thi bo qua — quyen da bi tu choi roi.
  }
}

function jsonError(message: string, status: number): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

// Tra ve user neu dang nhap hop le, neu khong tra ve Response 401.
// Cach dung: const auth = await requireAuth(req, supabaseAdmin);
//   if (auth instanceof Response) return auth; // 401
//   const user = auth;
export async function requireAuth(
  req: Request,
  supabaseAdmin: any,
): Promise<EdgeUser | Response> {
  const user = await getUserFromReq(req, supabaseAdmin);
  if (!user) return jsonError('Không thể xác thực phiên đăng nhập!', 401);
  return user;
}

// Tra ve user neu co 1 trong cac role liet ke, neu khong tra ve Response
// 401 (chua dang nhap) hoac 403 + logDenied (da dang nhap nhung sai role).
// Owner luon qua (isOwnerUser) — role 'owner' khong can nam trong danh sach.
export async function requireRole(
  req: Request,
  supabaseAdmin: any,
  ...roles: string[]
): Promise<EdgeUser | Response> {
  const user = await getUserFromReq(req, supabaseAdmin);
  if (!user) return jsonError('Không thể xác thực phiên đăng nhập!', 401);
  if (isOwnerUser(user)) return user;
  if (roles.includes(getRole(user))) return user;
  await logDenied(supabaseAdmin, {
    user,
    action: 'require_role',
    ip: getClientIp(req),
    detail: `Can role: ${roles.join(', ')}; co role: ${getRole(user)}`,
  });
  return jsonError('Bạn không có quyền dùng chức năng này!', 403);
}

// Tra ve user neu co DU TAT CA cac quyen liet ke (ALL required — khong
// phai ANY: goi requirePermission(req, c, 'a', 'b') doi ca 'a' VA 'b').
// Thieu 1 quyen cung tra ve Response 403 + logDenied. Owner luon qua
// (co toan bo catalog). Chua dang nhap -> Response 401.
export async function requirePermission(
  req: Request,
  supabaseAdmin: any,
  ...perms: string[]
): Promise<EdgeUser | Response> {
  const user = await getUserFromReq(req, supabaseAdmin);
  if (!user) return jsonError('Không thể xác thực phiên đăng nhập!', 401);
  const missing = perms.filter((p) => !hasPermission(user, p));
  if (missing.length === 0) return user;
  await logDenied(supabaseAdmin, {
    user,
    action: 'require_permission',
    ip: getClientIp(req),
    detail: `Thieu quyen: ${missing.join(', ')}`,
  });
  return jsonError('Bạn không có quyền dùng chức năng này!', 403);
}
