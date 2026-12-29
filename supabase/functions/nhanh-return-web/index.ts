// ============================================================================
// EDGE FUNCTION: nhanh-return-web (slice B 28/12/2026; phien theo tung
// nguoi dung 29/12/2026) — CHUA DEPLOY.
// Logic map: ban-do-lien-ket-phien-web-nhanh-xu-ly-hoan.md muc 13-14.
//
// Muc dich duy nhat: giu phien web Nhanh (cookie + CSRF) da ma hoa va goi
// 2 endpoint noi bo da bat payload that:
//   POST https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023
//   POST https://nhanh.vn/ecommerce/manage/loadorderdata?...&businessId=176023
// KHONG phai proxy tuy y: client khong gui duoc URL dich, chi chon action.
//
// BAO MAT:
// - Deploy voi verify_jwt = TRUE (mac dinh Supabase). Moi action tru 'link'
//   deu doi JWT user that + kiem tra quyen bang app_metadata o day.
// - MOI NGUOI MOT PHIEN: ma ghep gan nguoi tao (pairing.user_id), 'link'
//   luu phien cho dung nguoi do; status/check/revoke mac dinh phien cua
//   chinh actor; tick/lookup/listHandovers/jobRetry chi dung phien cua
//   actor dang thao tac — TUYET DOI khong fallback phien nguoi khac.
//   Chua lien ket -> nhanh_session_not_linked, het han ->
//   nhanh_session_expired. Owner xem metadata phien moi nguoi (status.
//   sessions, khong cookie) + thu hoi tung nguoi (revokeUserSession).
// - 'link' la duong cua extension: gateway chi can JWT hop le (anon key
//   cong khai), nhung ham doi MA GHEP 1 lan han 5 phut (chi luu hash) do
//   nguoi co returns.nhanh_session_manage tao o action 'pair' (phien cua
//   chinh minh). Sai/het han/da dung -> tu choi, dem attempts.
// - Cookie/CSRF ma hoa phong bi AES-256-GCM, khoa o Edge Secret
//   NHANH_WEB_SESSION_ENC_KEY (base64 32 byte), AAD gan business/session/
//   version. Thieu khoa hoac thieu CSRF -> FAIL-CLOSED, khong goi Nhanh.
// - Bang secret RLS bat, khong policy frontend (migration
//   20261228_nhanh_return_web.sql); chi service_role o ham nay doc/ghi.
// - Khong log cookie/CSRF/header/payload day du/HTML response. Loi chi luu
//   ma phan loai + thong diep da lam sach.
// - Tick: job ben vung + idempotency; timeout/chua ro -> 'unknown', KHONG
//   tu retry ghi. Retry job unknown doi quyen quan ly + doc lai lich su
//   truoc, chi gui lai khi chac chan chua co ban ghi va nguoi dung xac nhan.
//
// Actions: status | pair | link | check | revoke | revokeUserSession |
//          listHandovers | listMappings | saveMapping | lookup | tick |
//          listJobs | jobRetry | checkRestricted | saveRestricted |
//          revokeRestricted
// Quyen tung action (catalog permissions, thu hoi le thang cap):
//   pair/check/revoke: returns.nhanh_session_manage (phien cua minh)
//   revokeUserSession + status.sessions: chi Owner
//   lookup/tick: page.return_orders.ban_hang_hoan + returns.process
//                + returns.nhanh_session_manage
//   listHandovers: (returns.process hoac returns.handover_mapping_manage)
//                + returns.nhanh_session_manage
//   saveMapping: returns.handover_mapping_manage
//   saveRestricted/revokeRestricted: returns.restricted_manage
//   override don han che (tick/jobRetry): returns.restricted_override
//   jobRetry: page + returns.process + returns.nhanh_session_manage
//             + returns.job_retry
// ============================================================================

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { getUserFromReq, type EdgeUser } from '../_shared/auth.ts';
import { hasPermission, isOwnerUser } from '../_shared/permissions.ts';
import {
  APP_ID_TO_CHANNEL,
  RETURN_CHANNELS,
  SUGGEST_TYPES,
  buildAddReturnForm,
  buildHandoversForm,
  buildHistoriesForm,
  buildLookupForm,
  carrierKeyFromName,
  matchRestrictedOrder,
  normalizeRestrictedCode,
  channelFromPlatformName,
  channelFromSaleChannel,
  selectHandover,
  buildNhanhAjaxHeaders,
  mergeNhanhSetCookies,
  nhanhCookieMetadata,
  sanitizeNhanhMessages,
  validNhanhRefererAppId,
  validNhanhRefererAppIdSource,
  type NhanhSessionCookie,
  type TickLine,
} from './logic.ts';

const BUSINESS_ID = Number(Deno.env.get('NHANH_WEB_BUSINESS_ID') || '176023');
const KEY_VERSION = Number(Deno.env.get('NHANH_WEB_SESSION_KEY_VERSION') || '1');
const PAGE_PERM = 'page.return_orders.ban_hang_hoan';
const PAIR_TTL_MS = 5 * 60 * 1000;
const NHANH_TIMEOUT_MS = 20000;

// Allowlist endpoint Nhanh — chi 2 URL nay, khong nhan URL tu client.
const NHANH_ENDPOINTS = {
  addreturn: `https://nhanh.vn/ecommerce/manage/addreturn?businessId=${BUSINESS_ID}`,
  loadhandovers: `https://nhanh.vn/ecommerce/manage/loadorderdata?act=loadhandovers&businessId=${BUSINESS_ID}`,
} as const;
type NhanhEndpoint = keyof typeof NHANH_ENDPOINTS;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function fail(code: string, message: string, status = 400, extra: Record<string, unknown> = {}): Response {
  return json({ ok: false, code, error: message, ...extra }, status);
}

// ---------------------------------------------------------------------------
// Crypto helpers (WebCrypto, co san tren Deno)
// ---------------------------------------------------------------------------
const enc = new TextEncoder();
const dec = new TextDecoder();

function b64encode(bytes: Uint8Array): string {
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin);
}

function b64decode(text: string): Uint8Array {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Khoa ma hoa tu Edge Secret. Thieu/sai do dai -> null -> fail-closed.
async function loadEncKey(): Promise<CryptoKey | null> {
  const raw = Deno.env.get('NHANH_WEB_SESSION_ENC_KEY') || '';
  if (!raw) return null;
  try {
    const bytes = b64decode(raw.trim());
    if (bytes.length !== 32) return null;
    return await crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  } catch {
    return null;
  }
}

function aadFor(businessId: number, sessionId: string, version: number): Uint8Array {
  return enc.encode(`nhanh-web-session:${businessId}:${sessionId}:v${version}`);
}

type SessionPackage = {
  // Giữ nguyên thứ tự extension gửi và cả cookie trùng tên/domain/path
  // khác nhau; header Cookie được dựng đúng thứ tự này.
  cookies: NhanhSessionCookie[];
  csrfToken: string;
  userAgent?: string;
  refererAppId?: number;
  refererAppIdSource?: string;
  // App-Version extension cung cap khi link (neu co) — gui kem moi call
  // Nhanh. csrfSource chi de chan doan (cookie/manual/html/...), khong
  // phai gia tri token.
  appVersion?: string;
  csrfSource?: string;
};

// Chan doan an toan cua 1 call Nhanh: khong cookie/CSRF/HTML.
type NhanhDiagnostics = {
  httpStatus: number | null;
  contentType: string | null;
  nhanhCode: string | null;
  nhanhMessages?: string[];
  timeout?: boolean;
  refererAppId?: number | null;
  refererAppIdSource?: string | null;
};

async function encryptPackage(
  key: CryptoKey,
  pkg: SessionPackage,
  businessId: number,
  sessionId: string,
  version: number,
): Promise<{ ciphertext: string; nonce: string }> {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: aadFor(businessId, sessionId, version) },
    key,
    enc.encode(JSON.stringify(pkg)),
  );
  return { ciphertext: b64encode(new Uint8Array(cipher)), nonce: b64encode(nonce) };
}

async function decryptPackage(
  key: CryptoKey,
  ciphertext: string,
  nonce: string,
  businessId: number,
  sessionId: string,
  version: number,
): Promise<SessionPackage> {
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: b64decode(nonce), additionalData: aadFor(businessId, sessionId, version) },
    key,
    b64decode(ciphertext),
  );
  return JSON.parse(dec.decode(plain)) as SessionPackage;
}

// ---------------------------------------------------------------------------
// Goi Nhanh (allowlist) + phan loai ket qua, khong log secret
// ---------------------------------------------------------------------------
type NhanhResult =
  | { kind: 'ok'; data: any; setCookies: string[]; diag: NhanhDiagnostics }
  | { kind: 'session_expired'; setCookies: string[]; diag: NhanhDiagnostics }
  | { kind: 'business_error'; messages: string[]; setCookies: string[]; diag: NhanhDiagnostics }
  | { kind: 'http_error'; status: number; setCookies: string[]; diag: NhanhDiagnostics }
  | { kind: 'network_error'; timeout: boolean; diag: NhanhDiagnostics };

async function callNhanh(
  endpoint: NhanhEndpoint,
  form: URLSearchParams,
  pkg: SessionPackage,
  opts: { refererAppId?: number | null; refererAppIdSource?: string | null } = {},
): Promise<NhanhResult> {
  const refererAppId = validNhanhRefererAppId(opts.refererAppId ?? pkg.refererAppId);
  const refererAppIdSource = refererAppId
    ? validNhanhRefererAppIdSource(
        opts.refererAppId != null ? opts.refererAppIdSource || 'request-url' : pkg.refererAppIdSource,
      )
    : null;
  // FAIL-CLOSED: thieu CSRF trong goi phien thi khong goi Nhanh.
  if (!pkg.csrfToken) {
    return { kind: 'business_error', messages: ['csrf_missing'], setCookies: [], diag: { httpStatus: null, contentType: null, nhanhCode: null, refererAppId, refererAppIdSource } };
  }
  const cookieHeader = pkg.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NHANH_TIMEOUT_MS);
  try {
    const res = await fetch(NHANH_ENDPOINTS[endpoint], {
      method: 'POST',
      signal: controller.signal,
      headers: buildNhanhAjaxHeaders({
        businessId: BUSINESS_ID,
        refererAppId,
        cookieHeader,
        csrfToken: pkg.csrfToken,
        // Chi gui khi extension da cung cap luc link (khong tu bia version).
        appVersion: pkg.appVersion,
        userAgent: pkg.userAgent,
      }),
      body: form.toString(),
    });
    const setCookies = typeof (res.headers as any).getSetCookie === 'function'
      ? (res.headers as any).getSetCookie()
      : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
    const text = await res.text();
    let parsed: any = null;
    try { parsed = JSON.parse(text); } catch { /* HTML trang app/dang nhap */ }
    // Chan doan an toan: chi status/content-type/code, khong HTML/cookie.
    const diag: NhanhDiagnostics = {
      httpStatus: res.status,
      contentType: (res.headers.get('content-type') || '').split(';')[0].trim().slice(0, 100) || null,
      nhanhCode: parsed && typeof parsed === 'object' && 'code' in parsed
        ? String(parsed.code).slice(0, 32)
        : null,
      nhanhMessages: parsed && typeof parsed === 'object'
        ? sanitizeNhanhMessages(parsed.messages)
        : [],
      refererAppId,
      refererAppIdSource,
    };
    if (!parsed || typeof parsed !== 'object' || !('code' in parsed)) {
      // Tra HTML thay vi JSON = chua dang nhap / phien het han / token
      // khong phai phien web (bang chung probe 03/11/2026). Khong luu HTML.
      return { kind: 'session_expired', setCookies, diag };
    }
    if (Number(parsed.code) !== 1) {
      return { kind: 'business_error', messages: sanitizeNhanhMessages(parsed.messages), setCookies, diag };
    }
    if (!res.ok) return { kind: 'http_error', status: res.status, setCookies, diag };
    return { kind: 'ok', data: parsed, setCookies, diag };
  } catch (e) {
    const timeout = (e as Error)?.name === 'AbortError';
    return { kind: 'network_error', timeout, diag: { httpStatus: null, contentType: null, nhanhCode: null, timeout, refererAppId, refererAppIdSource } };
  } finally {
    clearTimeout(timer);
  }
}

// Tron Set-Cookie xoay phien theo danh tinh name+domain+path, giu cookie
// trung ten va thu tu header. Chi domain nhanh.vn (logic.ts kiem tra).
function mergeSetCookies(pkg: SessionPackage, setCookies: string[]): boolean {
  const merged = mergeNhanhSetCookies(pkg.cookies, setCookies);
  if (merged.changed) pkg.cookies = merged.cookies;
  return merged.changed;
}
function isNhanhDomain(domain: unknown): boolean {
  const d = String(domain || '').toLowerCase().replace(/^\./, '');
  return d === 'nhanh.vn' || d.endsWith('.nhanh.vn');
}

// ---------------------------------------------------------------------------
// Doc/ghi phien da ma hoa
// ---------------------------------------------------------------------------
type SessionRow = {
  id: string;
  business_id: number;
  // Chu phien (WMS user). Null = phien cu khong ro chu (migration
  // 20261229): khong dung cho bat ky ai, Owner thu hoi bang sessionId.
  user_id: string | null;
  user_email: string | null;
  status: string;
  account_label_masked: string | null;
  linked_at: string;
  last_checked_at: string | null;
  last_success_at: string | null;
  cookie_expires_at: string | null;
  fingerprint: string | null;
  csrf_present: boolean;
  cookie_count: number;
  key_version: number;
  version: number;
  app_version?: string | null;
  csrf_source?: string | null;
  csrf_length?: number | null;
  last_verify_http_status?: number | null;
  last_verify_content_type?: string | null;
  last_verify_nhanh_code?: string | null;
};

// Phien MOI NHAT cua dung 1 nguoi (moi trang thai) — cho status/revoke.
// Khong bao gio truy van phien cua nguoi khac o duong thao tac.
async function getOwnSession(admin: any, userId: string): Promise<SessionRow | null> {
  const { data } = await admin
    .from('nhanh_web_sessions')
    .select('*')
    .eq('business_id', BUSINESS_ID)
    .eq('user_id', userId)
    .order('linked_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as SessionRow) || null;
}

async function getLinkedSessionForUser(admin: any, userId: string): Promise<SessionRow | null> {
  const { data } = await admin
    .from('nhanh_web_sessions')
    .select('*')
    .eq('business_id', BUSINESS_ID)
    .eq('user_id', userId)
    .eq('status', 'linked')
    .maybeSingle();
  return (data as SessionRow) || null;
}

// Tai + giai ma goi phien CUA CHINH ACTOR. Khong co fallback phien nguoi
// khac du actor la Owner/Manager. Tra { session, pkg } hoac { error }.
async function loadSessionPackage(admin: any, user: EdgeUser): Promise<
  { session: SessionRow; pkg: SessionPackage } | { error: Response }
> {
  const session = await getLinkedSessionForUser(admin, user.id);
  if (!session) {
    const latest = await getOwnSession(admin, user.id);
    if (latest && (latest.status === 'expired' || latest.status === 'error')) {
      return { error: fail('nhanh_session_expired', 'Phiên Nhanh của bạn đã hết hạn. Liên kết lại phiên của chính bạn bằng extension.', 409) };
    }
    return { error: fail('nhanh_session_not_linked', 'Bạn chưa liên kết phiên Nhanh của chính mình. Tạo mã ghép và liên kết bằng extension trước khi bắn hoàn.', 409) };
  }
  const key = await loadEncKey();
  if (!key) {
    return { error: fail('enc_key_missing', 'Edge chưa cấu hình khóa mã hóa phiên (NHANH_WEB_SESSION_ENC_KEY). Đã dừng an toàn, không gọi Nhanh.', 503) };
  }
  if (session.key_version !== KEY_VERSION) {
    return { error: fail('enc_key_version_mismatch', 'Phiên được mã hóa bằng phiên bản khóa khác. Cần liên kết lại hoặc xoay khóa trong Edge.', 503) };
  }
  const { data: secret } = await admin
    .from('nhanh_web_session_secrets')
    .select('ciphertext, nonce')
    .eq('session_id', session.id)
    .maybeSingle();
  if (!secret) {
    return { error: fail('session_secret_missing', 'Không tìm thấy gói phiên đã mã hóa của bạn. Liên kết lại phiên của chính bạn.', 409) };
  }
  let pkg: SessionPackage;
  try {
    pkg = await decryptPackage(key, secret.ciphertext, secret.nonce, session.business_id, session.id, session.version);
  } catch {
    return { error: fail('session_decrypt_failed', 'Không giải mã được gói phiên của bạn. Liên kết lại phiên của chính bạn.', 503) };
  }
  if (!pkg.csrfToken) {
    return { error: fail('csrf_missing', 'Gói phiên của bạn thiếu CSRF token (Npos-Csrf-Token-V1). Đã dừng an toàn, không gọi Nhanh. Liên kết lại bằng extension có kèm CSRF.', 409) };
  }
  if (!Array.isArray(pkg.cookies) || !pkg.cookies.length) {
    return { error: fail('session_cookie_missing', 'Gói phiên của bạn không có cookie. Liên kết lại phiên của chính bạn.', 409) };
  }
  return { session, pkg };
}

// Sau moi call Nhanh: xoay cookie neu co Set-Cookie + cap nhat moc kiem tra.
async function persistSessionAfterCall(
  admin: any,
  session: SessionRow,
  pkg: SessionPackage,
  result: NhanhResult,
): Promise<void> {
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = {
    last_checked_at: now,
    updated_at: now,
    // Chan doan an toan cua lan goi gan nhat (khong cookie/CSRF/HTML).
    last_verify_http_status: result.diag.httpStatus,
    last_verify_content_type: result.diag.contentType,
    last_verify_nhanh_code: result.diag.nhanhCode,
  };
  if (result.kind === 'ok') patch.last_success_at = now;
  if (result.kind === 'session_expired') patch.status = 'expired';
  try {
    if (result.kind !== 'network_error' && mergeSetCookies(pkg, result.setCookies)) {
      const key = await loadEncKey();
      if (key) {
        const version = session.version + 1;
        const sealed = await encryptPackage(key, pkg, session.business_id, session.id, version);
        await admin.from('nhanh_web_session_secrets').update({
          ciphertext: sealed.ciphertext,
          nonce: sealed.nonce,
          key_version: KEY_VERSION,
          updated_at: now,
        }).eq('session_id', session.id);
        patch.version = version;
        patch.cookie_count = pkg.cookies.length;
        patch.fingerprint = (await sha256Hex(pkg.cookies.map((c) => `${c.name}=${c.value}`).join(';'))).slice(0, 16);
      }
    }
    await admin.from('nhanh_web_sessions').update(patch).eq('id', session.id);
  } catch {
    // Cap nhat metadata that bai khong duoc lam hong ket qua nghiep vu;
    // lan call sau se kiem tra lai phien tu dau.
  }
}

async function audit(admin: any, user: EdgeUser | null, action: string, details: Record<string, unknown>) {
  try {
    await admin.from('admin_action_logs').insert({
      user_id: user?.id ?? null,
      user_email: user?.email ?? null,
      action: `nhanh_return_web.${action}`,
      target_type: 'nhanh_return_web',
      details,
      result: 'success',
    });
  } catch { /* audit best-effort, khong chua secret */ }
}

async function scanHistory(admin: any, user: EdgeUser | null, row: Record<string, unknown>) {
  try {
    await admin.from('nhanh_return_scan_history').insert({
      ...row,
      actor_id: user?.id ?? null,
      actor_email: user?.email ?? null,
    });
  } catch { /* lich su best-effort */ }
}

function maskLabel(label: unknown): string | null {
  const text = String(label || '').trim().slice(0, 80);
  if (!text) return null;
  if (text.length <= 4) return `${text[0]}***`;
  return `${text.slice(0, 2)}***${text.slice(-2)}`;
}

function publicSession(session: SessionRow | null) {
  if (!session) return { linked: false, status: 'not_linked' };
  return {
    linked: session.status === 'linked',
    status: session.status,
    businessId: session.business_id,
    userId: session.user_id ?? null,
    userEmail: session.user_email ?? null,
    email: session.user_email ?? null,
    accountLabelMasked: session.account_label_masked,
    linkedAt: session.linked_at,
    lastCheckedAt: session.last_checked_at,
    lastSuccessAt: session.last_success_at,
    cookieExpiresAt: session.cookie_expires_at,
    csrfPresent: session.csrf_present,
    csrfSource: session.csrf_source ?? null,
    csrfLength: session.csrf_length ?? null,
    cookieCount: session.cookie_count,
    appVersion: session.app_version ?? null,
    fingerprint: session.fingerprint,
    lastVerify: {
      httpStatus: session.last_verify_http_status ?? null,
      contentType: session.last_verify_content_type ?? null,
      nhanhCode: session.last_verify_nhanh_code ?? null,
    },
  };
}

// ---------------------------------------------------------------------------
// Phan quyen tung action (app_metadata, khong tin frontend)
// ---------------------------------------------------------------------------
function canViewPage(user: EdgeUser): boolean {
  return hasPermission(user, PAGE_PERM);
}
// Quyen xu ly hoan co ban (chua tinh phien rieng) — dung cho checkRestricted.
function canProcessReturns(user: EdgeUser): boolean {
  return hasPermission(user, PAGE_PERM) && hasPermission(user, 'returns.process');
}
// Chi quan ly phien CUA CHINH MINH; quan ly phien nguoi khac chi Owner
// qua revokeUserSession/status.sessions, khong co quyen catalog nao mo.
function canManageSession(user: EdgeUser): boolean {
  return hasPermission(user, 'returns.nhanh_session_manage');
}
// Du dieu kien quyen de tick/lookup bang phien cua minh (phien da lien
// ket hay chua la viec cua loadSessionPackage, tra code rieng).
function canProcess(user: EdgeUser): boolean {
  return canProcessReturns(user) && canManageSession(user);
}
function canManageMapping(user: EdgeUser): boolean {
  return hasPermission(user, 'returns.handover_mapping_manage');
}
function canManageRestricted(user: EdgeUser): boolean {
  return hasPermission(user, 'returns.restricted_manage');
}
function canOverrideRestricted(user: EdgeUser): boolean {
  return hasPermission(user, 'returns.restricted_override');
}
function canRetryJob(user: EdgeUser): boolean {
  return canProcess(user) && hasPermission(user, 'returns.job_retry');
}

// ---------------------------------------------------------------------------
// Actions: status / pair / link / check / revoke
// ---------------------------------------------------------------------------
async function actionStatus(admin: any, user: EdgeUser) {
  if (!canViewPage(user) && !canManageSession(user)) {
    return fail('forbidden', 'Bạn không có quyền xem trang Xử lý đơn hoàn.', 403);
  }
  // session = phien cua CHINH actor (moi trang thai, de FE biet het han).
  const session = await getOwnSession(admin, user.id);
  const { data: mappings } = await admin
    .from('nhanh_return_handover_mappings')
    .select('*')
    .order('channel')
    .order('depot_id')
    .order('carrier_key');
  const owner = isOwnerUser(user);
  // Chi Owner thay metadata phien moi nguoi (ban moi nhat/nguoi, khong
  // cookie/CSRF). Nguoi khac khong nhan truong sessions.
  let sessions: unknown[] | undefined;
  if (owner) {
    const { data: rows } = await admin
      .from('nhanh_web_sessions')
      .select('*')
      .eq('business_id', BUSINESS_ID)
      .order('linked_at', { ascending: false })
      .limit(500);
    const seen = new Set<string>();
    sessions = [];
    for (const row of (rows || []) as SessionRow[]) {
      const key = row.user_id || `orphan:${row.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      sessions.push({ sessionId: row.id, ...publicSession(row) });
    }
  }
  return json({
    ok: true,
    session: publicSession(session),
    ...(owner ? { sessions } : {}),
    isOwner: owner,
    // Can flags gom 1 object cho FE moi + field phang cho FE cu.
    can: {
      process: canProcess(user),
      restrictedManage: canManageRestricted(user),
      restrictedOverride: canOverrideRestricted(user),
      sessionManage: canManageSession(user),
      handoverMappingManage: canManageMapping(user),
      jobRetry: canRetryJob(user),
      isOwner: owner,
    },
    mappings: mappings || [],
    canManageSession: canManageSession(user),
    canManageMapping: canManageMapping(user),
    canProcess: canProcess(user),
    canManageRestricted: canManageRestricted(user),
    canOverrideRestricted: canOverrideRestricted(user),
    canRetryJob: canRetryJob(user),
    restrictedOrders: canManageRestricted(user) ? await listRestrictedOrders(admin) : [],
  });
}

async function actionPair(admin: any, user: EdgeUser) {
  if (!canManageSession(user)) {
    return fail('forbidden', 'Bạn không có quyền liên kết phiên Nhanh của chính mình (returns.nhanh_session_manage).', 403);
  }
  // Vo hieu ma cu chua dung cua CHINH nguoi nay (chi 1 ma song/nguoi).
  await admin.from('nhanh_web_pairing_codes')
    .update({ used_at: new Date().toISOString() })
    .eq('created_by', user.id)
    .is('used_at', null);
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const raw = crypto.getRandomValues(new Uint8Array(16));
  const code = [...raw].map((b) => alphabet[b % alphabet.length]).join('');
  const display = code.replace(/(.{4})(?=.)/g, '$1-');
  const expiresAt = new Date(Date.now() + PAIR_TTL_MS).toISOString();
  const { error } = await admin.from('nhanh_web_pairing_codes').insert({
    code_hash: await sha256Hex(code),
    business_id: BUSINESS_ID,
    // Ma ghep gan nguoi tao: link chi luu phien cho dung nguoi nay.
    user_id: user.id,
    user_email: user.email ?? null,
    created_by: user.id,
    created_by_email: user.email ?? null,
    expires_at: expiresAt,
  });
  if (error) return fail('pair_create_failed', 'Không tạo được mã ghép. Kiểm tra migration đã chạy chưa.', 500);
  await audit(admin, user, 'pair_created', { expiresAt });
  // Ma chi hien 1 lan cho nguoi tao; DB chi giu hash.
  return json({ ok: true, pairingCode: display, expiresAt, ttlSeconds: PAIR_TTL_MS / 1000, userId: user.id });
}

async function actionLink(admin: any, body: any) {
  // Duong extension: khong co JWT user, bao ve bang ma ghep 1 lan/5 phut.
  const code = String(body?.pairingCode || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (code.length < 12) return fail('pairing_code_invalid', 'Mã ghép không hợp lệ.', 401);
  const codeHash = await sha256Hex(code);
  const { data: pairing } = await admin
    .from('nhanh_web_pairing_codes')
    .select('*')
    .eq('code_hash', codeHash)
    .maybeSingle();
  if (!pairing || pairing.used_at || new Date(pairing.expires_at).getTime() < Date.now()) {
    if (pairing && !pairing.used_at) {
      await admin.from('nhanh_web_pairing_codes')
        .update({ attempts: Number(pairing.attempts || 0) + 1 })
        .eq('id', pairing.id);
    }
    return fail('pairing_code_invalid', 'Mã ghép sai, đã dùng hoặc đã hết hạn 5 phút. Tạo mã mới trong WMS.', 401);
  }
  if (Number(pairing.attempts || 0) >= 10) {
    return fail('pairing_code_locked', 'Mã ghép đã bị khóa do thử sai nhiều lần. Tạo mã mới.', 429);
  }
  // Chu phien = nguoi tao ma ghep. Ma cu khong gan nguoi -> tu choi
  // (fail-closed), khong doan chu phien.
  const ownerUserId: string | null = pairing.user_id || pairing.created_by || null;
  const ownerEmail: string | null = pairing.user_email || pairing.created_by_email || null;
  if (!ownerUserId) {
    return fail('pairing_code_no_owner', 'Mã ghép không gắn người dùng WMS. Tạo mã ghép mới trong WMS rồi liên kết lại.', 401);
  }

  const key = await loadEncKey();
  if (!key) {
    return fail('enc_key_missing', 'Edge chưa cấu hình khóa mã hóa phiên (NHANH_WEB_SESSION_ENC_KEY). Chưa lưu gì cả.', 503);
  }

  // Loc cookie: chi domain nhanh.vn, gioi han so luong/kich thuoc.
  const incoming = Array.isArray(body?.cookies) ? body.cookies : [];
  const cookies = incoming
    .filter((c: any) => c && typeof c.name === 'string' && typeof c.value === 'string' && isNhanhDomain(c.domain))
    .slice(0, 60)
    .map((c: any) => ({
      name: String(c.name).slice(0, 200),
      value: String(c.value).slice(0, 8192),
      domain: String(c.domain).toLowerCase(),
      path: String(c.path || '/').slice(0, 200),
      expirationDate: typeof c.expirationDate === 'number' ? c.expirationDate : null,
      secure: c.secure === true,
      httpOnly: c.httpOnly === true,
      hostOnly: c.hostOnly === true,
      sameSite: typeof c.sameSite === 'string' ? c.sameSite.slice(0, 32) : null,
    }));
  if (!cookies.length) {
    return fail('no_nhanh_cookies', 'Extension không gửi cookie nào thuộc domain nhanh.vn. Hãy đăng nhập Nhanh trên Chrome rồi thử lại.', 400);
  }
  const totalSize = cookies.reduce((sum: number, c: any) => sum + c.name.length + c.value.length, 0);
  if (totalSize > 64 * 1024) return fail('cookies_too_large', 'Gói cookie quá lớn, đã từ chối lưu.', 400);

  // CSRF: extension tu tim cookie csrf hoac nguoi dung dan tay trong popup.
  // Thieu CSRF van luu phien nhung moi call Nhanh se fail-closed; o day
  // khong the kiem chung phien neu thieu CSRF -> tu choi luu de tranh
  // phien "da lien ket" ma khong dung duoc.
  const csrfToken = String(body?.csrfToken || '').trim().slice(0, 4096);
  if (!csrfToken) {
    return fail('csrf_missing', 'Chưa có CSRF token (Npos-Csrf-Token-V1). Extension không tự thấy thì dán token vào ô CSRF trong popup rồi gửi lại. Chưa lưu gì cả.', 400);
  }

  // App-Version + nguon CSRF: chi nhan khi extension cung cap, lam sach
  // chat (khong nhan gia tri tuy y dai/la). Khong co thi de trong.
  const rawAppVersion = String(body?.appVersion || body?.app_version || body?.extensionVersion || '').trim();
  const appVersion = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(rawAppVersion) ? rawAppVersion : undefined;
  const rawCsrfSource = String(body?.csrfSource || body?.csrf_source || '').trim().toLowerCase();
  const csrfSource = /^[a-z0-9][a-z0-9_-]{0,31}$/.test(rawCsrfSource)
    ? rawCsrfSource
    // Extension cu khong gui nguon: suy tu cookie co ten chua csrf trung
    // gia tri token thi 'cookie', con lai 'provided'. Chi ghi nhan nguon,
    // khong ghi gia tri.
    : (cookies.some((c: any) => /csrf/i.test(c.name) && c.value === csrfToken) ? 'cookie' : 'provided');

  const refererAppId = validNhanhRefererAppId(body?.refererAppId ?? body?.appId) ?? undefined;
  const refererAppIdSource = refererAppId
    ? validNhanhRefererAppIdSource(body?.refererAppIdSource) ?? undefined
    : undefined;
  const pkg: SessionPackage = {
    cookies,
    csrfToken,
    userAgent: String(body?.userAgent || '').slice(0, 300) || undefined,
    refererAppId,
    refererAppIdSource,
    appVersion,
    csrfSource,
  };
  const csrfHashShort = (await sha256Hex(csrfToken)).slice(0, 12);
  const cookieMetadata = nhanhCookieMetadata(cookies);
  // Chan doan an toan dung chung cho audit + response loi (khong gia tri
  // cookie/CSRF, chi so luong/nguon/do dai).
  const safeDiag = (diag: NhanhDiagnostics) => ({
    httpStatus: diag.httpStatus,
    contentType: diag.contentType,
    nhanhCode: diag.nhanhCode,
    nhanhMessages: diag.nhanhMessages || [],
    cookieCount: cookies.length,
    cookieMetadata,
    csrfSource,
    csrfLength: csrfToken.length,
    csrfHashShort,
    appVersion: appVersion ?? null,
    refererAppId: diag.refererAppId ?? refererAppId ?? null,
    refererAppIdSource: diag.refererAppIdSource ?? refererAppIdSource ?? null,
  });

  if (!refererAppId) {
    const diag = {
      httpStatus: null,
      contentType: null,
      nhanhCode: null,
      nhanhMessages: [],
      refererAppId: null,
      refererAppIdSource: null,
    };
    await audit(admin, { id: ownerUserId, email: ownerEmail } as EdgeUser, 'session_link_app_id_missing', {
      result: 'referer_app_id_missing',
      ...safeDiag(diag),
    });
    return fail(
      'referer_app_id_missing',
      'Extension chưa xác định được kênh Shopee/TikTok/Lazada đang mở trên Nhanh nên WMS chưa kiểm chứng/lưu phiên (không đoán kênh). Cập nhật extension, mở trang Nhập hoàn kho đúng kênh rồi liên kết lại.',
      400,
      { diagnostics: safeDiag(diag) },
    );
  }

  // Kiem chung phien bang request chi doc (list bien ban) truoc khi luu.
  const probe = await callNhanh('loadhandovers', buildHandoversForm(BUSINESS_ID), pkg);
  if (probe.kind !== 'ok') {
    await admin.from('nhanh_web_pairing_codes')
      .update({ attempts: Number(pairing.attempts || 0) + 1 })
      .eq('id', pairing.id);
    await audit(admin, { id: ownerUserId, email: ownerEmail } as EdgeUser, 'session_link_verify_failed', {
      result: probe.kind,
      ...safeDiag(probe.diag),
    });
    if (probe.kind === 'session_expired') {
      // Nhanh tra HTML trang dang nhap thay vi JSON: chua dang nhap /
      // phien da chet. Khac han loi verify (mang/HTTP/code nghiep vu).
      return fail('nhanh_not_logged_in', 'Chưa đăng nhập Nhanh hoặc phiên đã hết hạn (Nhanh trả trang đăng nhập). Đăng nhập Nhanh trên Chrome rồi liên kết lại.', 401, {
        messages: probe.diag.nhanhMessages || [],
        diagnostics: safeDiag(probe.diag),
      });
    }
    return fail('nhanh_session_verify_failed', 'Không kiểm chứng được phiên Nhanh (lỗi mạng/Nhanh từ chối). Chưa lưu gì cả, thử lại sau.', 502, {
      result: probe.kind,
      messages: probe.kind === 'business_error' ? probe.messages : (probe.diag.nhanhMessages || []),
      diagnostics: safeDiag(probe.diag),
    });
  }
  mergeSetCookies(pkg, probe.setCookies);

  // Thay phien cu CUA CHINH chu phien nay (xoa ciphertext) roi ghi ban
  // moi. Phien cua nguoi khac khong bi dung toi.
  const old = await getLinkedSessionForUser(admin, ownerUserId);
  if (old) {
    await admin.from('nhanh_web_session_secrets').delete().eq('session_id', old.id);
    await admin.from('nhanh_web_sessions')
      .update({ status: 'revoked', updated_at: new Date().toISOString() })
      .eq('id', old.id);
  }

  const expirations = cookies
    .map((c: any) => c.expirationDate)
    .filter((v: any) => typeof v === 'number' && v > 0);
  const now = new Date().toISOString();
  const { data: session, error: sessionError } = await admin
    .from('nhanh_web_sessions')
    .insert({
      business_id: BUSINESS_ID,
      user_id: ownerUserId,
      user_email: ownerEmail,
      status: 'linked',
      account_label_masked: maskLabel(body?.accountLabel),
      linked_by: ownerUserId,
      linked_by_email: ownerEmail,
      linked_at: now,
      last_checked_at: now,
      last_success_at: now,
      cookie_expires_at: expirations.length ? new Date(Math.min(...expirations) * 1000).toISOString() : null,
      fingerprint: (await sha256Hex(cookies.map((c: any) => `${c.name}=${c.value}`).join(';'))).slice(0, 16),
      csrf_present: true,
      csrf_source: csrfSource,
      csrf_length: csrfToken.length,
      app_version: appVersion ?? null,
      last_verify_http_status: probe.diag.httpStatus,
      last_verify_content_type: probe.diag.contentType,
      last_verify_nhanh_code: probe.diag.nhanhCode,
      cookie_count: cookies.length,
      cookie_domains: [...new Set(cookies.map((c: any) => c.domain))],
      key_version: KEY_VERSION,
      version: 1,
    })
    .select('*')
    .single();
  if (sessionError || !session) {
    return fail('session_save_failed', 'Không lưu được metadata phiên. Kiểm tra migration đã chạy chưa.', 500);
  }
  const sealed = await encryptPackage(key, pkg, BUSINESS_ID, session.id, 1);
  const { error: secretError } = await admin.from('nhanh_web_session_secrets').insert({
    session_id: session.id,
    ciphertext: sealed.ciphertext,
    nonce: sealed.nonce,
    algorithm: 'AES-256-GCM',
    key_version: KEY_VERSION,
    aad_version: 1,
  });
  if (secretError) {
    await admin.from('nhanh_web_sessions').delete().eq('id', session.id);
    return fail('session_save_failed', 'Không lưu được gói phiên đã mã hóa.', 500);
  }
  await admin.from('nhanh_web_pairing_codes')
    .update({ used_at: now, used_session_id: session.id })
    .eq('id', pairing.id);
  await audit(admin, { id: ownerUserId, email: ownerEmail } as EdgeUser, 'session_linked', {
    replacedPrevious: Boolean(old),
    ...safeDiag(probe.diag),
  });
  return json({ ok: true, session: publicSession(session as SessionRow) });
}

async function actionCheck(admin: any, user: EdgeUser) {
  if (!canManageSession(user)) {
    return fail('forbidden', 'Bạn không có quyền kiểm tra phiên Nhanh của chính mình (returns.nhanh_session_manage).', 403);
  }
  const loaded = await loadSessionPackage(admin, user);
  if ('error' in loaded) return loaded.error;
  const result = await callNhanh('loadhandovers', buildHandoversForm(BUSINESS_ID), loaded.pkg);
  await persistSessionAfterCall(admin, loaded.session, loaded.pkg, result);
  const session = await getOwnSession(admin, user.id);
  const checkedMessages = result.kind === 'business_error'
    ? result.messages
    : (result.diag.nhanhMessages || []);
  await audit(admin, user, 'session_checked', {
    result: result.kind,
    httpStatus: result.diag.httpStatus,
    contentType: result.diag.contentType,
    nhanhCode: result.diag.nhanhCode,
    nhanhMessages: checkedMessages,
    cookieCount: loaded.pkg.cookies.length,
    cookieMetadata: nhanhCookieMetadata(loaded.pkg.cookies),
    csrfSource: loaded.pkg.csrfSource ?? null,
    csrfLength: loaded.pkg.csrfToken.length,
    csrfHashShort: (await sha256Hex(loaded.pkg.csrfToken)).slice(0, 12),
    appVersion: loaded.pkg.appVersion ?? null,
    refererAppId: result.diag.refererAppId ?? loaded.pkg.refererAppId ?? null,
    refererAppIdSource: result.diag.refererAppIdSource ?? loaded.pkg.refererAppIdSource ?? null,
  });
  if (result.kind === 'session_expired') {
    return fail('nhanh_session_expired', 'Phiên Nhanh của bạn đã hết hạn. Liên kết lại phiên của chính bạn bằng extension.', 409, {
      result: result.kind,
      messages: checkedMessages,
      session: publicSession(session || loaded.session),
    });
  }
  return json({
    ok: result.kind === 'ok',
    result: result.kind,
    session: publicSession(session || loaded.session),
    ...(result.kind !== 'ok'
      ? {
          code: 'nhanh_session_verify_failed',
          error: 'Không kiểm chứng được phiên Nhanh của bạn (Nhanh đang lỗi hoặc từ chối).',
          messages: checkedMessages,
          diagnostics: {
            httpStatus: result.diag.httpStatus,
            contentType: result.diag.contentType,
            nhanhCode: result.diag.nhanhCode,
            nhanhMessages: checkedMessages,
            cookieCount: loaded.pkg.cookies.length,
            cookieMetadata: nhanhCookieMetadata(loaded.pkg.cookies),
            csrfHashShort: (await sha256Hex(loaded.pkg.csrfToken)).slice(0, 12),
            refererAppId: result.diag.refererAppId ?? loaded.pkg.refererAppId ?? null,
            refererAppIdSource: result.diag.refererAppIdSource ?? loaded.pkg.refererAppIdSource ?? null,
          },
        }
      : {}),
  });
}

// Thu hoi 1 ban ghi phien (xoa ciphertext + danh dau revoked).
async function revokeSessionRow(admin: any, session: SessionRow): Promise<void> {
  await admin.from('nhanh_web_session_secrets').delete().eq('session_id', session.id);
  await admin.from('nhanh_web_sessions')
    .update({ status: 'revoked', updated_at: new Date().toISOString() })
    .eq('id', session.id);
}

// revoke: thu hoi phien CUA CHINH actor.
async function actionRevoke(admin: any, user: EdgeUser) {
  if (!canManageSession(user)) {
    return fail('forbidden', 'Bạn không có quyền thu hồi phiên Nhanh của chính mình (returns.nhanh_session_manage).', 403);
  }
  const session = await getOwnSession(admin, user.id);
  if (!session || session.status === 'revoked') {
    return json({ ok: true, revoked: false, session: publicSession(session) });
  }
  await revokeSessionRow(admin, session);
  await audit(admin, user, 'session_revoked', { sessionId: session.id });
  return json({
    ok: true,
    revoked: true,
    session: publicSession({ ...session, status: 'revoked' }),
    note: 'Đã xóa bản sao phiên của bạn trong WMS. Muốn thu hồi thật, hãy đăng xuất/đổi mật khẩu tài khoản Nhanh của bạn.',
  });
}

// revokeUserSession {userId} (hoac {sessionId} cho phien cu khong ro chu):
// CHI Owner thu hoi phien cua nguoi khac. Idempotent: khong co phien dang
// song thi revoked=false.
async function actionRevokeUserSession(admin: any, user: EdgeUser, body: any) {
  if (!isOwnerUser(user)) {
    return fail('forbidden', 'Chỉ Owner mới thu hồi được phiên Nhanh của người khác.', 403);
  }
  const targetUserId = String(body?.userId || '').trim();
  const targetSessionId = String(body?.sessionId || '').trim();
  let session: SessionRow | null = null;
  if (targetSessionId) {
    const { data } = await admin
      .from('nhanh_web_sessions')
      .select('*')
      .eq('business_id', BUSINESS_ID)
      .eq('id', targetSessionId)
      .maybeSingle();
    session = (data as SessionRow) || null;
    if (!session) return fail('session_not_found', 'Không tìm thấy phiên cần thu hồi.', 404);
  } else if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetUserId)) {
    session = await getOwnSession(admin, targetUserId);
  } else {
    return fail('invalid_user_id', 'Thiếu userId (uuid) của người cần thu hồi phiên.');
  }
  if (!session || session.status === 'revoked') {
    return json({ ok: true, revoked: false, userId: session?.user_id ?? targetUserId ?? null, session: publicSession(session) });
  }
  await revokeSessionRow(admin, session);
  await audit(admin, user, 'session_revoked_by_owner', {
    sessionId: session.id,
    targetUserId: session.user_id,
    targetUserEmail: session.user_email,
  });
  return json({
    ok: true,
    revoked: true,
    userId: session.user_id,
    session: publicSession({ ...session, status: 'revoked' }),
  });
}


// ---------------------------------------------------------------------------
// Don han che: returns.restricted_manage nhap truoc, ban trung canh bao
// + chan auto-tick; override can returns.restricted_override.
// ---------------------------------------------------------------------------
function publicRestricted(row: any) {
  if (!row) return null;
  return {
    id: row.id, inputCode: row.input_code, codeKind: row.code_kind,
    aliases: row.aliases || [], originalOrderId: row.original_order_id,
    returnId: row.return_id, ecomOrderId: row.ecom_order_id,
    reason: row.reason, status: row.status, expiresAt: row.expires_at,
    createdByEmail: row.created_by_email, createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function listRestrictedOrders(admin: any) {
  const { data, error } = await admin.from('nhanh_return_restricted_orders')
    .select('*').eq('status', 'active').order('created_at', { ascending: false }).limit(200);
  if (error) throw new Error('restricted_table_unavailable');
  return (data || []).map(publicRestricted);
}

async function findRestricted(admin: any, identity: any) {
  const { data, error } = await admin.from('nhanh_return_restricted_orders')
    .select('*').eq('status', 'active').limit(1000);
  if (error) throw new Error('restricted_table_unavailable');
  return matchRestrictedOrder(data || [], identity);
}

async function resolveRestrictedIdentity(admin: any, code: string) {
  const aliases = new Set([normalizeRestrictedCode(code)]);
  const orderIds = new Set<number>();
  let returnId: string | null = null;
  let ecomOrderId: string | null = null;
  const orderCols = 'id, carrier_code, ecom_order_id';
  const returnCols = 'return_id, original_ecom_order_id, return_tracking_number';
  const queries = [
    admin.from('orders').select(orderCols).eq('carrier_code', code).limit(10),
    admin.from('orders').select(orderCols).eq('ecom_order_id', code).limit(10),
    admin.from('ecom_return_orders').select(returnCols).eq('return_tracking_number', code).limit(10),
    admin.from('ecom_return_orders').select(returnCols).eq('return_id', code).limit(10),
    admin.from('ecom_return_orders').select(returnCols).eq('original_ecom_order_id', code).limit(10),
  ];
  if (/^\d+$/.test(code)) queries.push(admin.from('orders').select(orderCols).eq('id', Number(code)).limit(5));
  const results = await Promise.all(queries);
  const orders: any[] = [];
  const returns: any[] = [];
  results.forEach((r: any, i: number) => {
    if (i < 2 || i === 5) orders.push(...(r.data || []));
    else returns.push(...(r.data || []));
  });
  for (const r of returns) {
    returnId = returnId || (r.return_id ? String(r.return_id) : null);
    ecomOrderId = ecomOrderId || (r.original_ecom_order_id ? String(r.original_ecom_order_id) : null);
    [r.return_id, r.original_ecom_order_id, r.return_tracking_number].forEach((v) => {
      const n = normalizeRestrictedCode(v); if (n) aliases.add(n);
    });
    if (r.original_ecom_order_id) {
      const { data } = await admin.from('orders').select(orderCols)
        .eq('ecom_order_id', r.original_ecom_order_id).limit(5);
      orders.push(...(data || []));
    }
  }
  for (const o of orders) {
    if (o.id) orderIds.add(Number(o.id));
    ecomOrderId = ecomOrderId || (o.ecom_order_id ? String(o.ecom_order_id) : null);
    [o.id, o.carrier_code, o.ecom_order_id].forEach((v) => {
      const n = normalizeRestrictedCode(v); if (n) aliases.add(n);
    });
  }
  if (orderIds.size === 1) {
    const [onlyId] = [...orderIds];
    const { data } = await admin.from('ecom_return_orders').select(returnCols)
      .eq('original_ecom_order_id', ecomOrderId || '').limit(10);
    for (const r of data || []) {
      returnId = returnId || (r.return_id ? String(r.return_id) : null);
      [r.return_id, r.original_ecom_order_id, r.return_tracking_number].forEach((v) => {
        const n = normalizeRestrictedCode(v); if (n) aliases.add(n);
      });
    }
    return { aliases: [...aliases], originalOrderId: onlyId, returnId, ecomOrderId, ambiguous: false };
  }
  return { aliases: [...aliases], originalOrderId: null, returnId, ecomOrderId, ambiguous: orderIds.size > 1 };
}

async function actionCheckRestricted(admin: any, user: EdgeUser, body: any) {
  if (!canProcessReturns(user)) return fail('forbidden', 'Bạn không có quyền bắn hàng hoàn.', 403);
  try {
    const hit = await findRestricted(admin, {
      scannedCode: body?.scannedCode, originalOrderId: body?.originalOrderId,
      returnId: body?.returnId, ecomOrderId: body?.ecomOrderId,
      trackingNumber: body?.trackingNumber, returnTrackingNumber: body?.returnTrackingNumber,
    });
    if (hit) {
      await scanHistory(admin, user, {
        scanned_code: String(body?.scannedCode || '').slice(0, 100) || null,
        normalized_code: normalizeRestrictedCode(body?.scannedCode) || null,
        scan_kind: String(body?.scanKind || '').slice(0, 50) || null,
        original_order_id: body?.originalOrderId ? Number(body.originalOrderId) : hit.original_order_id,
        return_id: body?.returnId ? String(body.returnId) : hit.return_id,
        result: 'restricted_hit', detail: { restrictedId: hit.id, reason: hit.reason },
      });
      await audit(admin, user, 'restricted_hit', { restrictedId: hit.id, originalOrderId: body?.originalOrderId || hit.original_order_id });
    }
    return json({ ok: true, restricted: publicRestricted(hit), canOverrideRestricted: canOverrideRestricted(user) });
  } catch {
    return fail('restricted_check_failed', 'Không kiểm tra được danh sách Đơn hạn chế. Đã dừng an toàn, chưa tick.', 503);
  }
}

async function actionSaveRestricted(admin: any, user: EdgeUser, body: any) {
  if (!canManageRestricted(user)) return fail('forbidden', 'Bạn không có quyền quản lý Đơn hạn chế (returns.restricted_manage).', 403);
  const code = String(body?.code || '').trim().slice(0, 100);
  const reason = String(body?.reason || '').trim().slice(0, 500);
  const codeKind = ['auto','order_id','tracking','return_tracking','return_id','ecom_order'].includes(body?.codeKind) ? body.codeKind : 'auto';
  if (!code) return fail('invalid_restricted_code', 'Nhập mã đơn cần hạn chế.');
  if (!reason) return fail('invalid_restricted_reason', 'Nhập lý do hạn chế để nhân viên biết khi bắn trúng.');
  let expiresAt: string | null = null;
  if (body?.expiresAt) {
    const d = new Date(body.expiresAt);
    if (!Number.isFinite(d.getTime()) || d.getTime() <= Date.now()) return fail('invalid_restricted_expiry', 'Hạn hạn chế phải ở tương lai.');
    expiresAt = d.toISOString();
  }
  const identity = await resolveRestrictedIdentity(admin, code);
  if (identity.ambiguous) return fail('restricted_ambiguous', 'Mã này khớp nhiều đơn gốc. Nhập ID đơn gốc Nhanh để hạn chế đúng đơn.', 409);
  const row = {
    input_code: code, normalized_code: normalizeRestrictedCode(code), code_kind: codeKind,
    aliases: identity.aliases, original_order_id: identity.originalOrderId,
    return_id: identity.returnId, ecom_order_id: identity.ecomOrderId,
    reason, status: 'active', expires_at: expiresAt,
    updated_by: user.id, updated_by_email: user.email ?? null, updated_at: new Date().toISOString(),
  };
  let saved;
  if (body?.id) {
    const { data, error } = await admin.from('nhanh_return_restricted_orders')
      .update(row).eq('id', body.id).select('*').single();
    if (error) return fail('restricted_save_failed', 'Không lưu được Đơn hạn chế.', 500);
    saved = data;
  } else {
    const { data, error } = await admin.from('nhanh_return_restricted_orders')
      .insert({ ...row, created_by: user.id, created_by_email: user.email ?? null })
      .select('*').single();
    if (error) return fail('restricted_save_failed', 'Không lưu được Đơn hạn chế. Kiểm tra migration.', 500);
    saved = data;
  }
  await audit(admin, user, 'restricted_saved', { restrictedId: saved.id, originalOrderId: saved.original_order_id, expiresAt });
  return json({ ok: true, restricted: publicRestricted(saved), restrictedOrders: await listRestrictedOrders(admin) });
}

async function actionRevokeRestricted(admin: any, user: EdgeUser, body: any) {
  if (!canManageRestricted(user)) return fail('forbidden', 'Bạn không có quyền gỡ Đơn hạn chế (returns.restricted_manage).', 403);
  const id = String(body?.id || '');
  if (!id) return fail('invalid_restricted_id', 'Thiếu Đơn hạn chế cần gỡ.');
  const { data, error } = await admin.from('nhanh_return_restricted_orders').update({
    status: 'revoked', revoked_by: user.id, revoked_by_email: user.email ?? null,
    revoked_at: new Date().toISOString(), updated_by: user.id,
    updated_by_email: user.email ?? null, updated_at: new Date().toISOString(),
  }).eq('id', id).select('*').single();
  if (error) return fail('restricted_revoke_failed', 'Không gỡ được Đơn hạn chế.', 500);
  await audit(admin, user, 'restricted_revoked', { restrictedId: id, originalOrderId: data.original_order_id });
  return json({ ok: true, restrictedOrders: await listRestrictedOrders(admin) });
}

// ---------------------------------------------------------------------------
// Actions: listHandovers / mapping / lookup
// ---------------------------------------------------------------------------
async function actionListHandovers(admin: any, user: EdgeUser) {
  if (!canManageSession(user) || (!canProcessReturns(user) && !canManageMapping(user))) {
    return fail('forbidden', 'Bạn không có quyền xem biên bản hàng hoàn.', 403);
  }
  const loaded = await loadSessionPackage(admin, user);
  if ('error' in loaded) return loaded.error;
  const result = await callNhanh('loadhandovers', buildHandoversForm(BUSINESS_ID), loaded.pkg);
  await persistSessionAfterCall(admin, loaded.session, loaded.pkg, result);
  if (result.kind === 'session_expired') {
    return fail('nhanh_session_expired', 'Phiên Nhanh của bạn đã hết hạn. Liên kết lại phiên của chính bạn bằng extension.', 409, { result: result.kind });
  }
  if (result.kind !== 'ok') {
    return fail('nhanh_handovers_failed', 'Không lấy được danh sách biên bản từ Nhanh (Nhanh đang lỗi hoặc từ chối).', 502, { result: result.kind });
  }
  const rows = Array.isArray(result.data?.data) ? result.data.data : [];
  const handovers = rows.map((h: any) => ({
    id: Number(h.id),
    type: Number(h.type),
    description: String(h.description || ''),
    depotName: String(h.depotName || ''),
    carrierName: String(h.carrierName || ''),
    carrierKey: carrierKeyFromName(h.carrierName),
    createdDate: String(h.createdDate || ''),
    label: String(h.label || h.id),
  })).filter((h: any) => Number.isInteger(h.id) && h.id > 0);
  const { data: mappings } = await admin
    .from('nhanh_return_handover_mappings')
    .select('*')
    .order('channel').order('depot_id').order('carrier_key');
  return json({ ok: true, handovers, mappings: mappings || [] });
}

async function actionSaveMapping(admin: any, user: EdgeUser, body: any) {
  if (!canManageMapping(user)) {
    return fail('forbidden', 'Bạn không có quyền cấu hình mapping biên bản (returns.handover_mapping_manage).', 403);
  }
  const channel = String(body?.channel || '');
  const channelInfo = RETURN_CHANNELS[channel];
  if (!channelInfo) return fail('invalid_channel', 'Kênh không hợp lệ (shopee/tiktok/lazada).');
  const depotId = Number(body?.depotId);
  const handoverId = Number(body?.handoverId);
  const carrierKey = String(body?.carrierKey || '');
  if (![180540, 225005].includes(depotId)) return fail('invalid_depot', 'Kho không hợp lệ (180540 AMELIE / 225005 LUNARA).');
  if (!Number.isInteger(handoverId) || handoverId <= 0) return fail('invalid_handover', 'Mã biên bản không hợp lệ.');
  if (!['SPX', 'GHN', 'VTP', 'JT', 'SELF', 'GRAB', 'OTHER'].includes(carrierKey)) {
    return fail('invalid_carrier', 'HVC đơn gốc không hợp lệ.');
  }
  const status = ['active', 'paused', 'closed', 'expired'].includes(body?.status) ? body.status : 'active';
  const row = {
    channel,
    app_id: channelInfo.appId,
    depot_id: depotId,
    depot_label: depotId === 180540 ? 'AMELIE' : 'LUNARA',
    carrier_key: carrierKey,
    handover_id: handoverId,
    handover_label: String(body?.handoverLabel || '').slice(0, 200) || null,
    session_date: body?.sessionDate || null,
    valid_from: body?.validFrom || null,
    valid_until: body?.validUntil || null,
    status,
    note: String(body?.note || '').slice(0, 500) || null,
    updated_by: user.id,
    updated_by_email: user.email ?? null,
    updated_at: new Date().toISOString(),
  };
  let saved;
  if (body?.id) {
    const { data, error } = await admin
      .from('nhanh_return_handover_mappings').update(row).eq('id', body.id).select('*').single();
    if (error) return fail('mapping_save_failed', 'Không lưu được mapping biên bản.', 500);
    saved = data;
  } else {
    const { data, error } = await admin
      .from('nhanh_return_handover_mappings')
      .insert({ ...row, created_by: user.id, created_by_email: user.email ?? null })
      .select('*').single();
    if (error) return fail('mapping_save_failed', 'Không lưu được mapping biên bản.', 500);
    saved = data;
  }
  await audit(admin, user, 'mapping_saved', { channel, depotId, carrierKey, handoverId, status });
  return json({ ok: true, mapping: saved });
}

async function actionLookup(admin: any, user: EdgeUser, body: any) {
  if (!canProcess(user)) return fail('forbidden', 'Bạn không có quyền bắn hàng hoàn.', 403);
  const appId = Number(body?.appId);
  const suggestType = String(body?.suggestType || '');
  const keyword = String(body?.keyword || '').trim().slice(0, 100);
  if (!APP_ID_TO_CHANNEL[appId]) return fail('invalid_app_id', 'appId kênh không hợp lệ.');
  if (!Object.values(SUGGEST_TYPES).includes(suggestType)) {
    return fail('invalid_suggest_type', 'Loại mã chưa được xác minh payload (chỉ mã trả / mã vận đơn gốc).');
  }
  if (!keyword) return fail('invalid_keyword', 'Thiếu mã cần tra cứu.');
  const loaded = await loadSessionPackage(admin, user);
  if ('error' in loaded) return loaded.error;
  const result = await callNhanh(
    'addreturn',
    buildLookupForm({ appId, suggestType, keyword, businessId: BUSINESS_ID }),
    loaded.pkg,
    { refererAppId: appId, refererAppIdSource: 'request-url' },
  );
  await persistSessionAfterCall(admin, loaded.session, loaded.pkg, result);
  if (result.kind === 'session_expired') {
    return fail('nhanh_session_expired', 'Phiên Nhanh của bạn đã hết hạn. Liên kết lại phiên của chính bạn bằng extension.', 409);
  }
  if (result.kind !== 'ok') {
    return fail('nhanh_lookup_failed', 'Nhanh không trả kết quả tra cứu cho mã này.', 502, {
      result: result.kind,
      messages: result.kind === 'business_error' ? result.messages : [],
    });
  }
  const d = result.data?.data || {};
  // Chi tra truong can cho kiem dem/tick; bo thong tin khach.
  return json({
    ok: true,
    order: {
      id: Number(d.id),
      businessId: Number(d.businessId || BUSINESS_ID),
      status: d.statusInfor ? { id: Number(d.statusInfor.id), name: String(d.statusInfor.name || '') } : null,
      carrier: d.carrierInfor ? {
        id: Number(d.carrierInfor.id),
        name: String(d.carrierInfor.name || ''),
        trackingNumber: String(d.carrierInfor.trackingNumber || ''),
        carrierKey: carrierKeyFromName(d.carrierInfor.name),
      } : null,
      products: (Array.isArray(d.productInfor) ? d.productInfor : []).map((p: any) => ({
        orderProductId: Number(p.orderProductId),
        productId: Number(p.productId),
        name: String(p.name || ''),
        quantity: Number(p.quantity || 0),
        price: Number(p.price || 0),
        image: String(p.image || ''),
      })),
      totalMoney: Number(d.totalMoney || 0),
      createdAt: String(d.createdAt || ''),
    },
  });
}

// ---------------------------------------------------------------------------
// Tick hoan: job ben vung + idempotency + doc lai lich su de xac minh
// ---------------------------------------------------------------------------
async function fetchHistories(
  admin: any,
  session: SessionRow,
  pkg: SessionPackage,
  opts: { orderId?: number; handoverId?: number | null; appId?: number | null },
): Promise<{ ok: boolean; records: any[] }> {
  const result = await callNhanh(
    'addreturn',
    buildHistoriesForm({ orderId: opts.orderId, handoverId: opts.handoverId, businessId: BUSINESS_ID }),
    pkg,
    { refererAppId: opts.appId, refererAppIdSource: opts.appId ? 'request-url' : null },
  );
  await persistSessionAfterCall(admin, session, pkg, result);
  if (result.kind !== 'ok') return { ok: false, records: [] };
  const rows = Array.isArray(result.data?.data) ? result.data.data : [];
  return {
    ok: true,
    records: rows.map((r: any) => ({
      id: String(r.id ?? ''),
      typeId: Number(r.typeInfor?.id || 0),
      typeName: String(r.typeInfor?.name || ''),
      statusId: Number(r.statusInfor?.id || 0),
      statusName: String(r.statusInfor?.name || ''),
      totalQuantity: Number(r.totalQuantity || 0),
      totalProductValue: Number(r.totalProductValue || 0),
      createdAt: String(r.createdAt || r.createdDate || ''),
      handoverId: Number(r.handoverId || r.handoverIds?.[0] || 0) || null,
      createdBy: String(
        r.createdByName || r.createdByEmail || r.createdBy || r.userName || r.username || '',
      ).slice(0, 200) || null,
    })),
  };
}

async function updateJob(admin: any, jobId: string, patch: Record<string, unknown>) {
  await admin.from('nhanh_return_tick_jobs')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', jobId);
}

function publicJob(job: any) {
  if (!job) return null;
  return {
    id: job.id,
    status: job.status,
    originalOrderId: job.original_order_id,
    returnId: job.return_id,
    channel: job.channel,
    depotId: job.depot_id,
    carrierKey: job.carrier_key,
    handoverId: job.handover_id,
    noHandoverAck: job.no_handover_ack,
    manifest: job.manifest,
    nhanhReturnOrderId: job.nhanh_return_order_id,
    attempts: job.attempts,
    lastErrorCode: job.last_error_code,
    lastErrorMessage: job.last_error_message,
    scannedCode: job.scanned_code,
    scanKind: job.scan_kind,
    sessionUserId: job.session_user_id ?? null,
    sessionId: job.session_id ?? null,
    createdByEmail: job.created_by_email,
    createdAt: job.created_at,
    verifiedAt: job.verified_at,
  };
}


// ---------------------------------------------------------------------------
// Chong tick chong (Vinh chot 29/12/2026): don da tick hoan truoc do thi
// WMS chan tuyet doi, khong co confirmRetick. Vi du don 3 SP tra 3 kien:
// kien dau tick tren WMS, kien sau popup ma hoan/bien ban/thoi gian/nguoi
// tick va huong dan len Nhanh xoa don hoan cu roi them don moi.
// Nguon bang chung:
// - Job WMS ticked/already_ticked/unknown/dang xu ly hoac co returnOrderId.
// - Scan history result=ticked.
// - Lich su Nhanh type 16 (don hoan mot phan = da nhan/tick hoan).
// Type 17 don le KHONG tu chan: Nhanh co the tao san ban ghi den bu mat
// hang truoc khi kho tick; chi chan type 17 khi job/scan WMS xac nhan.
// ---------------------------------------------------------------------------
function priorTickFromJob(job: any, records: any[] = []) {
  if (!job) return null;
  const record = records.find((r) => String(r.id) === String(job.nhanh_return_order_id || '')) || null;
  return {
    source: 'wms_job',
    jobId: job.id,
    status: job.status,
    returnOrderId: job.nhanh_return_order_id || record?.id || null,
    handoverId: job.handover_id || record?.handoverId || null,
    tickedAt: job.verified_at || job.sent_at || job.created_at || record?.createdAt || null,
    tickedBy: job.created_by_email || record?.createdBy || null,
    records,
  };
}

async function findPriorTick(
  admin: any,
  user: EdgeUser,
  opts: {
    originalOrderId: number;
    appId: number;
    loaded?: { session: SessionRow; pkg: SessionPackage } | null;
    excludeJobId?: string | null;
  },
): Promise<
  | { ok: true; prior: any | null; records: any[]; loaded: { session: SessionRow; pkg: SessionPackage } }
  | { ok: false; error: Response }
> {
  const { data: jobs } = await admin
    .from('nhanh_return_tick_jobs')
    .select('*')
    .eq('original_order_id', opts.originalOrderId)
    .order('created_at', { ascending: false })
    .limit(20);
  const priorJob = (jobs || []).find((job: any) =>
    job.id !== opts.excludeJobId &&
    (['ticked', 'already_ticked', 'unknown', 'queued', 'sending', 'verifying'].includes(job.status) ||
      Boolean(job.nhanh_return_order_id))
  ) || null;

  const { data: scans } = await admin
    .from('nhanh_return_scan_history')
    .select('*')
    .eq('original_order_id', opts.originalOrderId)
    .eq('result', 'ticked')
    .order('created_at', { ascending: false })
    .limit(5);
  const priorScan = (scans || []).find((row: any) => row.job_id !== opts.excludeJobId) || null;

  let loaded = opts.loaded || null;
  if (!loaded) {
    const result = await loadSessionPackage(admin, user);
    if ('error' in result) {
      // Da co bang chung WMS thi van chan duoc ke ca khi phien het han.
      if (priorJob) return { ok: true, prior: priorTickFromJob(priorJob), records: [], loaded: null as any };
      if (priorScan) {
        return {
          ok: true,
          records: [],
          loaded: null as any,
          prior: {
            source: 'wms_scan_history',
            jobId: priorScan.job_id,
            status: 'ticked',
            returnOrderId: priorScan.detail?.nhanhReturnOrderId || null,
            handoverId: priorScan.handover_id || null,
            tickedAt: priorScan.created_at,
            tickedBy: priorScan.actor_email || null,
            records: [],
          },
        };
      }
      return { ok: false, error: result.error };
    }
    loaded = result;
  }

  const histories = await fetchHistories(admin, loaded.session, loaded.pkg, {
    orderId: opts.originalOrderId,
    appId: opts.appId,
  });
  if (!histories.ok) {
    if (priorJob) return { ok: true, prior: priorTickFromJob(priorJob), records: [], loaded };
    return {
      ok: false,
      error: fail(
        'return_history_check_failed',
        'Không đọc được lịch sử hoàn trên Nhanh để kiểm tra tick chồng. WMS đã dừng an toàn, chưa tick. Kiểm tra trực tiếp trên Nhanh.vn rồi thử lại.',
        502,
      ),
    };
  }
  const records = histories.records.filter((r) => [16, 17].includes(r.typeId));
  if (priorJob) return { ok: true, prior: priorTickFromJob(priorJob, records), records, loaded };
  if (priorScan) {
    const record = records.find((r) => String(r.id) === String(priorScan.detail?.nhanhReturnOrderId || '')) || records[0] || null;
    return {
      ok: true,
      records,
      loaded,
      prior: {
        source: 'wms_scan_history',
        jobId: priorScan.job_id,
        status: 'ticked',
        returnOrderId: priorScan.detail?.nhanhReturnOrderId || record?.id || null,
        handoverId: priorScan.handover_id || record?.handoverId || null,
        tickedAt: priorScan.created_at || record?.createdAt || null,
        tickedBy: priorScan.actor_email || record?.createdBy || null,
        records,
      },
    };
  }
  const receiptRecord = records.find((r) => r.typeId === 16) || null;
  if (receiptRecord) {
    return {
      ok: true,
      records,
      loaded,
      prior: {
        source: 'nhanh_history',
        jobId: null,
        status: receiptRecord.statusName || 'Đã tick hoàn',
        returnOrderId: receiptRecord.id || null,
        handoverId: receiptRecord.handoverId || null,
        tickedAt: receiptRecord.createdAt || null,
        tickedBy: receiptRecord.createdBy || null,
        records,
      },
    };
  }
  return { ok: true, prior: null, records, loaded };
}

function alreadyTickedResponse(prior: any, records: any[] = []) {
  const code = prior?.returnOrderId ? ` mã hoàn ${prior.returnOrderId}` : '';
  return fail(
    'already_ticked_on_nhanh',
    `Đơn đã được tick hoàn${code} trước đó. Tick chồng trên WMS rất dễ gây lỗi số lượng/biên bản nên WMS đã chặn, chưa tick thêm. Vui lòng lên Nhanh.vn xóa đơn hoàn cũ rồi thêm đơn hoàn mới theo tổng hàng thực nhận.`,
    409,
    { priorTick: prior, records: records.length ? records : (prior?.records || []) },
  );
}

async function actionCheckAlreadyTicked(admin: any, user: EdgeUser, body: any) {
  if (!canProcess(user)) return fail('forbidden', 'Bạn không có quyền bắn/tick hàng hoàn.', 403);
  const originalOrderId = Number(body?.originalOrderId);
  const appId = Number(body?.appId);
  if (!Number.isInteger(originalOrderId) || originalOrderId <= 0) {
    return fail('invalid_order', 'Thiếu ID đơn gốc Nhanh.');
  }
  if (!APP_ID_TO_CHANNEL[appId]) return fail('invalid_app_id', 'appId kênh không hợp lệ.');
  const checked = await findPriorTick(admin, user, { originalOrderId, appId });
  if (!checked.ok) return checked.error;
  if (checked.prior) {
    await scanHistory(admin, user, {
      scanned_code: String(body?.scannedCode || '').slice(0, 100) || null,
      normalized_code: normalizeRestrictedCode(body?.scannedCode) || null,
      scan_kind: String(body?.scanKind || '').slice(0, 50) || null,
      original_order_id: originalOrderId,
      return_id: body?.returnId ? String(body.returnId) : null,
      handover_id: checked.prior.handoverId || null,
      result: 'already_ticked_blocked',
      detail: { priorTick: checked.prior },
    });
    return alreadyTickedResponse(checked.prior, checked.records);
  }
  return json({ ok: true, alreadyTicked: false, records: checked.records });
}

// Gui 1 job da co (tick moi hoac retry). Khong tu retry khi unknown:
// ham nay chi duoc goi tu tick dau tien hoac jobRetry da qua cong xac nhan.
async function executeTickJob(admin: any, user: EdgeUser, job: any): Promise<Response> {
  // Phien cua ACTOR dang tick/retry — khong dung phien nguoi tao job hay
  // bat ky ai khac neu actor chua lien ket/het han.
  const loaded = await loadSessionPackage(admin, user);
  if ('error' in loaded) {
    await updateJob(admin, job.id, { status: 'blocked', last_error_code: 'session_unavailable' });
    return loaded.error;
  }
  const lines = (job.manifest || []) as TickLine[];
  await updateJob(admin, job.id, {
    status: 'sending',
    session_user_id: user.id,
    session_id: loaded.session.id,
    attempts: Number(job.attempts || 0) + 1,
    sent_at: new Date().toISOString(),
    last_error_code: null,
    last_error_message: null,
  });

  const form = buildAddReturnForm({
    appId: Number(job.app_id),
    orderId: Number(job.original_order_id),
    handoverId: job.handover_id ? Number(job.handover_id) : null,
    lines,
    businessId: BUSINESS_ID,
  });
  const result = await callNhanh('addreturn', form, loaded.pkg, {
    refererAppId: Number(job.app_id),
    refererAppIdSource: 'request-url',
  });
  await persistSessionAfterCall(admin, loaded.session, loaded.pkg, result);

  if (result.kind === 'network_error') {
    // Da gui nhung khong ro Nhanh da ghi hay chua: unknown, khong retry mu.
    await updateJob(admin, job.id, {
      status: 'unknown',
      last_error_code: result.timeout ? 'nhanh_timeout' : 'nhanh_network_error',
      last_error_message: 'Đã gửi nhưng mất kết nối/timeout, chưa rõ Nhanh đã ghi hay chưa. Không tự gửi lại.',
    });
    await scanHistory(admin, user, {
      job_id: job.id, scanned_code: job.scanned_code, scan_kind: job.scan_kind,
      original_order_id: job.original_order_id, return_id: job.return_id,
      channel: job.channel, depot_id: job.depot_id, carrier_key: job.carrier_key,
      handover_id: job.handover_id, result: 'unknown', detail: {},
    });
    const { data: fresh } = await admin.from('nhanh_return_tick_jobs').select('*').eq('id', job.id).single();
    return json({ ok: false, code: 'tick_unknown', error: 'Chưa rõ kết quả tick trên Nhanh. Kiểm tra lịch sử trước khi thử lại.', job: publicJob(fresh) }, 202);
  }

  if (result.kind === 'session_expired') {
    await updateJob(admin, job.id, {
      status: 'failed',
      last_error_code: 'nhanh_session_expired',
      last_error_message: 'Phiên Nhanh của bạn đã hết hạn, Nhanh chưa ghi tick này. Liên kết lại phiên của chính bạn rồi thử lại job.',
    });
    const { data: fresh } = await admin.from('nhanh_return_tick_jobs').select('*').eq('id', job.id).single();
    return fail('nhanh_session_expired', 'Phiên Nhanh của bạn đã hết hạn. Liên kết lại phiên của chính bạn.', 409, { job: publicJob(fresh) });
  }

  if (result.kind !== 'ok') {
    const messages = result.kind === 'business_error' ? result.messages : [];
    await updateJob(admin, job.id, {
      status: 'failed',
      last_error_code: 'nhanh_rejected',
      last_error_message: messages.join('; ').slice(0, 500) || 'Nhanh từ chối tick hoàn.',
    });
    const { data: fresh } = await admin.from('nhanh_return_tick_jobs').select('*').eq('id', job.id).single();
    return fail('nhanh_rejected', messages[0] || 'Nhanh từ chối tick hoàn.', 422, { job: publicJob(fresh), messages });
  }

  const returnOrderId = result.data?.data?.returnOrderId != null
    ? String(result.data.data.returnOrderId)
    : null;
  await updateJob(admin, job.id, {
    status: 'verifying',
    nhanh_return_order_id: returnOrderId,
  });

  // Doc lai lich su de xac minh (khong ket luan chi bang response tick).
  const histories = await fetchHistories(admin, loaded.session, loaded.pkg, {
    orderId: Number(job.original_order_id),
    handoverId: job.handover_id ? Number(job.handover_id) : null,
    appId: Number(job.app_id),
  });
  const verified = histories.ok && histories.records.some((r) =>
    (returnOrderId && r.id === returnOrderId) || [16, 17].includes(r.typeId)
  );
  if (verified) {
    await updateJob(admin, job.id, { status: 'ticked', verified_at: new Date().toISOString() });
  } else {
    await updateJob(admin, job.id, {
      status: 'unknown',
      last_error_code: 'verify_not_found',
      last_error_message: 'Nhanh báo cập nhật thành công nhưng chưa thấy bản ghi hoàn khi đọc lại lịch sử. Không tự gửi lại.',
    });
  }
  await scanHistory(admin, user, {
    job_id: job.id, scanned_code: job.scanned_code, scan_kind: job.scan_kind,
    original_order_id: job.original_order_id, return_id: job.return_id,
    channel: job.channel, depot_id: job.depot_id, carrier_key: job.carrier_key,
    handover_id: job.handover_id,
    result: verified ? 'ticked' : 'unknown',
    detail: { nhanhReturnOrderId: returnOrderId },
  });
  await audit(admin, user, 'tick_executed', {
    jobId: job.id,
    originalOrderId: job.original_order_id,
    handoverId: job.handover_id,
    verified,
    nhanhReturnOrderId: returnOrderId,
  });
  const { data: fresh } = await admin.from('nhanh_return_tick_jobs').select('*').eq('id', job.id).single();
  return json({
    ok: verified,
    code: verified ? 'ticked' : 'tick_unknown',
    ...(verified ? {} : { error: 'Nhanh đã nhận nhưng chưa xác minh được bản ghi hoàn. Không tự gửi lại.' }),
    job: publicJob(fresh),
    histories: histories.records,
  }, verified ? 200 : 202);
}

async function actionTick(admin: any, user: EdgeUser, body: any) {
  if (!canProcess(user)) return fail('forbidden', 'Bạn không có quyền bắn/tick hàng hoàn.', 403);
  const originalOrderId = Number(body?.originalOrderId);
  if (!Number.isInteger(originalOrderId) || originalOrderId <= 0) {
    return fail('invalid_order', 'Thiếu ID đơn gốc Nhanh.');
  }
  const inputLines = Array.isArray(body?.lines) ? body.lines : [];
  if (!inputLines.length || inputLines.length > 50) {
    return fail('invalid_lines', 'Danh sách sản phẩm kiểm đếm không hợp lệ.');
  }

  // Don goc tu DB la nguon quyet dinh kenh/kho/HVC (khong tin client).
  const { data: order } = await admin
    .from('orders')
    .select('id, status, sale_channel, depot_id, carrier_name, carrier_code, ecom_order_id')
    .eq('id', originalOrderId)
    .maybeSingle();
  if (!order) return fail('order_not_found', 'Không tìm thấy đơn gốc trong WMS. Đồng bộ đơn trước khi tick.', 404);

  let channel = channelFromSaleChannel(order.sale_channel);
  if (!channel && body?.returnId) {
    const { data: ret } = await admin
      .from('ecom_return_orders')
      .select('platform_name')
      .eq('return_id', String(body.returnId))
      .maybeSingle();
    channel = channelFromPlatformName(ret?.platform_name);
  }
  if (!channel && RETURN_CHANNELS[String(body?.channel || '')]) {
    // Chi dung kenh client khi DB khong suy duoc (vd Lazada chua ro
    // sale_channel); van doi chieu appId o duoi.
    channel = String(body.channel);
  }
  if (!channel) return fail('channel_unknown', 'Không xác định được kênh của đơn gốc, đã chặn tick để tránh sai biên bản.', 409);
  const channelInfo = RETURN_CHANNELS[channel];
  const depotId = Number(order.depot_id);
  if (!depotId) return fail('depot_unknown', 'Đơn gốc thiếu kho (depot_id), đã chặn tick. Không đoán kho từ tên sản phẩm.', 409);
  const carrierKey = carrierKeyFromName(order.carrier_name || '');

  // Don han che: fail-closed, chan auto/staff; chi nguoi co
  // returns.restricted_override xac nhan ngoai le moi qua.
  let restrictedHit: any = null;
  try {
    restrictedHit = await findRestricted(admin, {
      scannedCode: body?.scannedCode, originalOrderId,
      returnId: body?.returnId, ecomOrderId: order.ecom_order_id,
      trackingNumber: order.carrier_code,
    });
  } catch {
    return fail('restricted_check_failed', 'Không kiểm tra được danh sách Đơn hạn chế. Đã dừng an toàn, chưa tick.', 503);
  }
  if (restrictedHit && !(body?.confirmRestricted === true && canOverrideRestricted(user))) {
    await scanHistory(admin, user, {
      scanned_code: String(body?.scannedCode || '').slice(0, 100) || null,
      normalized_code: normalizeRestrictedCode(body?.scannedCode) || null,
      scan_kind: String(body?.scanKind || '').slice(0, 50) || null,
      original_order_id: originalOrderId, return_id: body?.returnId ? String(body.returnId) : null,
      channel, depot_id: depotId, carrier_key: carrierKey,
      result: 'restricted_blocked', detail: { restrictedId: restrictedHit.id, reason: restrictedHit.reason },
    });
    return fail('restricted_order', `ĐƠN HẠN CHẾ: ${restrictedHit.reason}. Đã chặn tick tự động. ${canOverrideRestricted(user) ? 'Xác nhận ngoại lệ để tiếp tục.' : 'Báo người có quyền xác nhận ngoại lệ xử lý.'}`, 409, {
      restricted: publicRestricted(restrictedHit), canOverrideRestricted: canOverrideRestricted(user),
    });
  }
  if (restrictedHit) {
    await audit(admin, user, 'restricted_override', { restrictedId: restrictedHit.id, originalOrderId, reason: restrictedHit.reason });
  }

  // Doi chieu dong san pham voi order_products: productId/SL/gia tu DB.
  const { data: dbProducts } = await admin
    .from('order_products')
    .select('product_id, product_code, product_name, quantity, price')
    .eq('order_id', originalOrderId);
  const dbByProduct = new Map<string, any>();
  for (const p of dbProducts || []) {
    if (p.product_id != null) dbByProduct.set(String(p.product_id), p);
  }
  const lines: TickLine[] = [];
  const qtyByProduct = new Map<string, number>();
  for (const [i, raw] of inputLines.entries()) {
    const orderProductId = Number(raw?.orderProductId);
    const productId = Number(raw?.productId);
    const quantity = Number(raw?.quantity);
    const received = Number(raw?.received);
    if (!Number.isInteger(orderProductId) || orderProductId <= 0) {
      return fail('invalid_line', `Dòng ${i + 1}: thiếu orderProductId từ lookup Nhanh.`);
    }
    const db = dbByProduct.get(String(productId));
    if (!db) {
      return fail('line_not_in_order', `Dòng ${i + 1}: sản phẩm ${productId} không thuộc đơn gốc trong WMS, đã chặn tick.`, 409);
    }
    if (!Number.isInteger(quantity) || quantity <= 0 || quantity > Number(db.quantity || 0)) {
      return fail('invalid_line_quantity', `Dòng ${i + 1}: SL xuất không khớp đơn gốc.`, 409);
    }
    if (!Number.isInteger(received) || received < 0 || received > quantity) {
      return fail('invalid_received', `Dòng ${i + 1}: SL nhận thực tế không hợp lệ.`);
    }
    // Cung productId tach nhieu dong lookup: tong SL khong vuot don goc.
    const summed = (qtyByProduct.get(String(productId)) || 0) + quantity;
    if (summed > Number(db.quantity || 0)) {
      return fail('invalid_line_quantity', `Dòng ${i + 1}: tổng SL sản phẩm vượt SL xuất của đơn gốc.`, 409);
    }
    qtyByProduct.set(String(productId), summed);
    const missing = quantity - received;
    const disposition = raw?.missingDisposition === 'receipt' ? 'receipt' : 'lost';
    const lost = disposition === 'receipt' ? 0 : missing;
    const receipt = disposition === 'receipt' ? missing : 0;
    lines.push({
      orderProductId,
      productId,
      productCode: String(db.product_code || raw?.productCode || ''),
      name: String(db.product_name || raw?.name || ''),
      quantity,
      received,
      lost,
      receipt,
      // Gia tu DB; DB gia 0 thi dung gia lookup client gui (da doi chieu
      // productId/SL o tren). Status 2 = Dang khieu nai khi co mat hang.
      price: Number(db.price || 0) > 0 ? Number(db.price) : Number(raw?.price || 0),
      status: lost > 0 ? 2 : 0,
    });
  }

  // Tu chon bien ban theo mapping kenh + kho + HVC don goc.
  const { data: mappings } = await admin
    .from('nhanh_return_handover_mappings')
    .select('*')
    .eq('status', 'active');
  const picked = selectHandover(mappings || [], { channel, depotId, carrierKey });
  let handoverId: number | null = null;
  let noHandoverAck = false;
  if (picked.status === 'matched') {
    handoverId = Number(picked.handover!.handover_id);
    if (body?.handoverId && Number(body.handoverId) !== handoverId) {
      return fail('handover_mismatch', 'Biên bản client chọn không khớp mapping tự chọn, đã chặn để tránh tick sai biên bản.', 409, {
        expectedHandoverId: handoverId,
      });
    }
  } else if (picked.status === 'ambiguous') {
    const chosen = Number(body?.handoverId);
    if (!picked.candidates.some((c) => Number(c.handover_id) === chosen)) {
      return fail('handover_ambiguous', 'Có nhiều biên bản cùng tổ hợp kênh + kho + HVC đang active. Chọn tay một biên bản và sửa mapping.', 409, {
        candidates: picked.candidates.map((c) => ({ handoverId: c.handover_id, label: c.handover_label })),
      });
    }
    handoverId = chosen;
  } else {
    // Khong co bien ban khop: van tick duoc (Vinh chot muc 14.6) nhung
    // bat buoc canh bao + xac nhan ro rang truoc.
    if (body?.noHandoverAck !== true) {
      return fail('no_handover_mapping', `Không có biên bản khớp tổ hợp ${channelInfo.label} + kho ${depotId} + HVC ${carrierKey}. Tick sẽ không vào biên bản nào. Xác nhận vẫn tick để tiếp tục.`, 409, {
        combo: { channel, depotId, carrierKey },
      });
    }
    noHandoverAck = true;
  }

  const payloadHash = await sha256Hex(JSON.stringify(lines.map((l) => [
    l.orderProductId, l.productId, l.quantity, l.received, l.lost, l.receipt, l.price, l.status,
  ])));
  const idempotencyKey = await sha256Hex(`${originalOrderId}|${handoverId ?? ''}|${payloadHash}`);

  const { data: existing } = await admin
    .from('nhanh_return_tick_jobs')
    .select('*')
    .eq('idempotency_key', idempotencyKey)
    .maybeSingle();
  if (existing && (
    ['ticked', 'already_ticked', 'unknown', 'queued', 'sending', 'verifying'].includes(existing.status) ||
    existing.nhanh_return_order_id
  )) {
    const prior = priorTickFromJob(existing);
    await scanHistory(admin, user, {
      scanned_code: String(body?.scannedCode || '').slice(0, 100) || null,
      normalized_code: normalizeRestrictedCode(body?.scannedCode) || null,
      scan_kind: String(body?.scanKind || '').slice(0, 50) || null,
      original_order_id: originalOrderId, return_id: body?.returnId ? String(body.returnId) : null,
      channel, depot_id: depotId, carrier_key: carrierKey, handover_id: prior.handoverId,
      result: 'already_ticked_blocked', detail: { priorTick: prior },
    });
    return alreadyTickedResponse(prior);
  }
  if (existing) {
    return fail('duplicate_job', 'Đã có job tick giống hệt nhưng chưa tick thành công. Xử lý job cũ bên dưới, không tạo job trùng.', 409, {
      job: publicJob(existing),
    });
  }

  // Chong tick chong tuyet doi: kiem tra job/scan WMS + lich su Nhanh
  // ngay truoc khi tao job (bat ca truong hop nguoi khac vua tick trong
  // luc dang kiem dem). Khong co confirmRetick tren WMS.
  const checked = await findPriorTick(admin, user, {
    originalOrderId,
    appId: channelInfo.appId,
  });
  if (!checked.ok) return checked.error;
  const loaded = checked.loaded;
  if (checked.prior) {
    await scanHistory(admin, user, {
      scanned_code: String(body?.scannedCode || '').slice(0, 100) || null,
      normalized_code: normalizeRestrictedCode(body?.scannedCode) || null,
      scan_kind: String(body?.scanKind || '').slice(0, 50) || null,
      original_order_id: originalOrderId, return_id: body?.returnId ? String(body.returnId) : null,
      channel, depot_id: depotId, carrier_key: carrierKey,
      handover_id: checked.prior.handoverId || handoverId,
      result: 'already_ticked_blocked', detail: { priorTick: checked.prior },
    });
    return alreadyTickedResponse(checked.prior, checked.records);
  }

  const { data: job, error: jobError } = await admin
    .from('nhanh_return_tick_jobs')
    .insert({
      idempotency_key: idempotencyKey,
      original_order_id: originalOrderId,
      return_id: body?.returnId ? String(body.returnId) : null,
      ecom_order_id: order.ecom_order_id ? String(order.ecom_order_id) : null,
      channel,
      app_id: channelInfo.appId,
      depot_id: depotId,
      carrier_key: carrierKey,
      handover_id: handoverId,
      no_handover_ack: noHandoverAck,
      status: 'queued',
      manifest: lines,
      payload_hash: payloadHash,
      scanned_code: String(body?.scannedCode || '').slice(0, 100) || null,
      scan_kind: String(body?.scanKind || '').slice(0, 50) || null,
      session_user_id: user.id,
      session_id: loaded.session.id,
      created_by: user.id,
      created_by_email: user.email ?? null,
    })
    .select('*')
    .single();
  if (jobError || !job) {
    // Unique index chong trung (cung don + bien ban dang song/da tick).
    return fail('duplicate_live_job', 'Đơn này đã có job tick đang xử lý hoặc đã tick vào biên bản này. Không tạo job trùng.', 409);
  }
  return executeTickJob(admin, user, job);
}

async function actionJobRetry(admin: any, user: EdgeUser, body: any) {
  if (!canRetryJob(user)) {
    return fail('forbidden', 'Bạn không có quyền thử lại job tick (cần returns.job_retry cùng quyền xử lý hoàn và phiên Nhanh của chính mình).', 403);
  }
  const jobId = String(body?.jobId || '');
  const { data: job } = await admin
    .from('nhanh_return_tick_jobs').select('*').eq('id', jobId).maybeSingle();
  if (!job) return fail('job_not_found', 'Không tìm thấy job tick.', 404);
  if (job.status === 'ticked' || job.status === 'already_ticked') {
    return json({ ok: true, code: 'already_ticked', job: publicJob(job) });
  }
  if (['queued', 'sending', 'verifying'].includes(job.status)) {
    return fail('job_in_progress', 'Job đang xử lý, không thử lại song song.', 409, { job: publicJob(job) });
  }
  if (!['failed', 'unknown', 'blocked'].includes(job.status)) {
    return fail('job_not_retryable', `Job ở trạng thái ${job.status} không thử lại được.`, 409, { job: publicJob(job) });
  }

  try {
    const hit = await findRestricted(admin, {
      scannedCode: job.scanned_code, originalOrderId: job.original_order_id,
      returnId: job.return_id, ecomOrderId: job.ecom_order_id,
    });
    if (hit && !(body?.confirmRestricted === true && canOverrideRestricted(user))) {
      return fail('restricted_order', `ĐƠN HẠN CHẾ: ${hit.reason}. ${canOverrideRestricted(user) ? 'Xác nhận ngoại lệ trước khi thử lại job.' : 'Bạn không có quyền xác nhận ngoại lệ (returns.restricted_override).'}`, 409, {
        restricted: publicRestricted(hit), canOverrideRestricted: canOverrideRestricted(user), job: publicJob(job),
      });
    }
    if (hit) await audit(admin, user, 'restricted_override_retry', { restrictedId: hit.id, jobId: job.id });
  } catch {
    return fail('restricted_check_failed', 'Không kiểm tra được danh sách Đơn hạn chế. Đã dừng an toàn.', 503);
  }

  // Truoc khi gui lai: doc lich su. Da co ban ghi khop thi danh dau ticked,
  // khong gui nua. Job unknown ma chua thay ban ghi: doi xac nhan ro rang.
  const loaded = await loadSessionPackage(admin, user);
  if ('error' in loaded) return loaded.error;
  const histories = await fetchHistories(admin, loaded.session, loaded.pkg, {
    orderId: Number(job.original_order_id),
    handoverId: job.handover_id ? Number(job.handover_id) : null,
    appId: Number(job.app_id),
  });
  const found = histories.ok && histories.records.some((r) =>
    (job.nhanh_return_order_id && r.id === String(job.nhanh_return_order_id)) ||
    (job.status === 'unknown' && [16, 17].includes(r.typeId))
  );
  if (found) {
    await updateJob(admin, job.id, { status: 'ticked', verified_at: new Date().toISOString() });
    const { data: fresh } = await admin.from('nhanh_return_tick_jobs').select('*').eq('id', job.id).single();
    return json({ ok: true, code: 'ticked', job: publicJob(fresh), histories: histories.records });
  }
  const otherPrior = await findPriorTick(admin, user, {
    originalOrderId: Number(job.original_order_id),
    appId: Number(job.app_id),
    loaded,
    excludeJobId: job.id,
  });
  if (!otherPrior.ok) return otherPrior.error;
  if (otherPrior.prior) return alreadyTickedResponse(otherPrior.prior, otherPrior.records);
  if (job.status === 'unknown' && body?.confirmUnknownRetry !== true) {
    return fail('unknown_retry_needs_confirm', 'Job chưa rõ kết quả và chưa thấy bản ghi hoàn khi đọc lại. Xác nhận đã kiểm tra tay trên Nhanh rồi mới gửi lại.', 409, {
      job: publicJob(job),
      histories: histories.records,
    });
  }
  await audit(admin, user, 'job_retry', { jobId: job.id, previousStatus: job.status });
  return executeTickJob(admin, user, job);
}

async function actionListJobs(admin: any, user: EdgeUser, body: any) {
  if (!canViewPage(user)) return fail('forbidden', 'Bạn không có quyền xem trang Bắn hàng hoàn.', 403);
  let query = admin.from('nhanh_return_tick_jobs').select('*')
    .order('created_at', { ascending: false }).limit(50);
  if (body?.originalOrderId) query = query.eq('original_order_id', Number(body.originalOrderId));
  const { data } = await query;
  return json({ ok: true, jobs: (data || []).map(publicJob), canRetry: canRetryJob(user), canRetryJob: canRetryJob(user) });
}

// ---------------------------------------------------------------------------
// Handler chinh
// ---------------------------------------------------------------------------
serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return fail('method_not_allowed', 'Chỉ nhận POST.', 405);

  const admin = createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  );

  let body: any = {};
  try { body = await req.json(); } catch { return fail('invalid_json', 'Body không phải JSON hợp lệ.'); }
  const action = String(body?.action || '');

  // 'link' la duong extension (ma ghep thay JWT user). Gateway van doi
  // verify_jwt=true nen extension gui anon key lam Bearer + apikey.
  if (action === 'link') return actionLink(admin, body);

  const user = await getUserFromReq(req, admin);
  if (!user) return fail('unauthorized', 'Không thể xác thực phiên đăng nhập!', 401);

  switch (action) {
    case 'status': return actionStatus(admin, user);
    case 'pair': return actionPair(admin, user);
    case 'check': return actionCheck(admin, user);
    case 'revoke': return actionRevoke(admin, user);
    case 'revokeUserSession': return actionRevokeUserSession(admin, user, body);
    case 'listHandovers': return actionListHandovers(admin, user);
    case 'listMappings': return actionStatus(admin, user);
    case 'saveMapping': return actionSaveMapping(admin, user, body);
    case 'lookup': return actionLookup(admin, user, body);
    case 'checkAlreadyTicked': return actionCheckAlreadyTicked(admin, user, body);
    case 'tick': return actionTick(admin, user, body);
    case 'listJobs': return actionListJobs(admin, user, body);
    case 'jobRetry': return actionJobRetry(admin, user, body);
    case 'checkRestricted': return actionCheckRestricted(admin, user, body);
    case 'saveRestricted': return actionSaveRestricted(admin, user, body);
    case 'revokeRestricted': return actionRevokeRestricted(admin, user, body);
    default: return fail('unknown_action', `Action không hợp lệ: ${action || '(trống)'}`);
  }
});
