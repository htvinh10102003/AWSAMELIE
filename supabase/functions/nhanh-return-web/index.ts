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
  deriveDailyHandoverMappings,
  vnDayWindow,
  returnOrderBlockReason,
  buildNhanhAjaxHeaders,
  mergeNhanhSetCookies,
  nhanhCookieMetadata,
  sanitizeNhanhMessages,
  isNhanhPermissionMessage,
  compareExtensionVersion,
  historiesReusable,
  sanitizeHistoryRecordsInput,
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
  // Vinh chot 30/12: ai vao duoc trang Xử lý đơn hoàn deu ban/tick duoc
  // (ke ca tick bo sung), khong can returns.process rieng.
  return hasPermission(user, PAGE_PERM);
}
// Chi quan ly phien CUA CHINH MINH; quan ly phien nguoi khac chi Owner
// qua revokeUserSession/status.sessions, khong co quyen catalog nao mo.
function canManageSession(user: EdgeUser): boolean {
  return hasPermission(user, PAGE_PERM) || hasPermission(user, 'returns.nhanh_session_manage');
}
// Du dieu kien quyen de tick/lookup bang phien cua minh (phien da lien
// ket hay chua la viec cua loadSessionPackage, tra code rieng).
function canProcess(user: EdgeUser): boolean {
  return canProcessReturns(user);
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
  return canProcess(user);
}
// Tick mat hang loat: chi Owner thay/dung (Vinh chot 30/12). Frontend an
// tool, Edge chan ca preview lan inspect/tick/retry mang scanKind bulk.
function isBulkLostScanKind(value: any): boolean {
  return String(value || '') === 'bulk_lost_ecom';
}
function bulkLostForbidden(user: EdgeUser) {
  return isOwnerUser(user)
    ? null
    : fail('owner_only', 'Tick mất hàng loạt chỉ dành cho Owner.', 403);
}


// ---------------------------------------------------------------------------
// Extension executor: job ky HMAC bang device token, thuc thi same-origin
// trong Chrome cua chinh nhan vien. Edge khong nhan/luu cookie/CSRF nua.
// ---------------------------------------------------------------------------
function canonicalJson(value: any): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}
async function hmacHex(key: string, message: string): Promise<string> {
  const cryptoKey = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function publicDevice(device: any) {
  if (!device) return { paired: false, ready: false, status: 'not_paired' };
  const fresh = device.last_seen_at && Date.now() - new Date(device.last_seen_at).getTime() < 120000;
  return {
    paired: device.status === 'active', ready: Boolean(device.ready && fresh),
    status: device.status, deviceId: device.id, deviceName: device.device_name,
    userId: device.user_id, userEmail: device.user_email,
    extensionVersion: device.extension_version, pairedAt: device.paired_at,
    lastSeenAt: device.last_seen_at, lastReadyAt: device.last_ready_at,
    hasNhanhTab: device.has_nhanh_tab, hasAddReturnTab: device.has_add_return_tab,
    hasCapturedCsrf: device.has_captured_csrf, refererAppId: device.referer_app_id,
  };
}
async function getActiveDevice(admin: any, userId: string) {
  const { data } = await admin.from('nhanh_extension_devices').select('*')
    .eq('business_id', BUSINESS_ID).eq('user_id', userId).eq('status', 'active')
    .order('paired_at', { ascending: false }).limit(1).maybeSingle();
  return data || null;
}
async function createExtensionJob(admin: any, user: EdgeUser, action: string, payload: any, opts: any = {}) {
  const device = await getActiveDevice(admin, user.id);
  if (!device) return { error: fail('extension_not_paired', 'Bạn chưa ghép PC/extension của chính mình. Ghép thiết bị trước khi bắn hoàn; WMS không mượn phiên người khác.', 409) };
  const payloadHash = await sha256Hex(canonicalJson(payload));
  const { data, error } = await admin.from('nhanh_extension_jobs').insert({
    business_id: BUSINESS_ID, user_id: user.id, user_email: user.email ?? null,
    device_id: device.id, tick_job_id: opts.tickJobId || null,
    parent_job_id: opts.parentJobId || null, action, purpose: opts.purpose || action,
    context: { ...(opts.context || {}), extensionVersion: device.extension_version || null }, payload, payload_hash: payloadHash,
    expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
  }).select('*').single();
  if (error || !data) return { error: fail('extension_job_create_failed', 'Không tạo được việc cho extension trên PC của bạn. Kiểm tra migration extension executor.', 500) };
  return { job: data, device };
}
function pendingExtensionResponse(created: any, message = 'Đang chờ PC chính chủ xử lý bằng phiên Nhanh của chính bạn.') {
  return json({
    ok: true, pending: true, extensionJobId: created.job.id,
    jobId: created.job.tick_job_id || undefined, message,
    device: publicDevice(created.device),
  }, 202);
}
function sanitizeExtensionValue(value: any, depth = 0): any {
  if (depth > 6) return null;
  if (Array.isArray(value)) return value.slice(0, 200).map((v) => sanitizeExtensionValue(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value).slice(0, 100)) {
      // csrfPresent chi la co boolean trong meta job, khong phai gia tri CSRF.
      if (k === 'csrfPresent') { out[k] = v === true ? true : v === false ? false : null; continue; }
      if (/cookie|csrf|token|authorization|password|secret/i.test(k)) continue;
      out[k.slice(0, 100)] = sanitizeExtensionValue(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string') return value.slice(0, 2000);
  return value;
}
// Meta an toan cua job extension (co che/HTTP/ma Nhanh/appId kenh/co
// CSRF hay khong). Whitelist cung khi luu + khi tra extensionJobStatus;
// khong bao gio gia tri cookie/CSRF/token.
function sanitizeJobMeta(meta: any) {
  if (!meta || typeof meta !== 'object') return null;
  const mechanism = ['jquery', 'axios', 'fetch'].includes(meta.mechanism) ? meta.mechanism : null;
  const httpStatus = Number.isInteger(meta.httpStatus) && meta.httpStatus >= 100 && meta.httpStatus <= 599
    ? meta.httpStatus : null;
  const nhanhCode = typeof meta.nhanhCode === 'number' && Number.isFinite(meta.nhanhCode)
    ? meta.nhanhCode : null;
  const out = {
    mechanism,
    httpStatus,
    nhanhCode,
    appId: validNhanhRefererAppId(meta.appId),
    tabAppId: validNhanhRefererAppId(meta.tabAppId),
    csrfPresent: meta.csrfPresent === true ? true : meta.csrfPresent === false ? false : null,
  };
  return Object.values(out).some((v) => v != null) ? out : null;
}

async function deviceFromToken(admin: any, body: any) {
  const token = String(body?.deviceToken || '');
  if (!/^[0-9a-f]{64}$/i.test(token)) return null;
  const { data } = await admin.from('nhanh_extension_devices').select('*')
    .eq('token_hash', await sha256Hex(token)).eq('status', 'active').maybeSingle();
  return data ? { device: data, token } : null;
}
async function actionDevicePair(admin: any, body: any) {
  const code = String(body?.pairingCode || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const token = String(body?.deviceToken || '');
  if (code.length < 12 || !/^[0-9a-f]{64}$/i.test(token)) return fail('pairing_code_invalid', 'Mã ghép hoặc device token không hợp lệ.', 401);
  const tokenHash = await sha256Hex(token);
  const { data: existing } = await admin.from('nhanh_extension_devices').select('*')
    .eq('token_hash', tokenHash).maybeSingle();
  const { data: pairing } = await admin.from('nhanh_web_pairing_codes').select('*')
    .eq('code_hash', await sha256Hex(code)).maybeSingle();
  if (!pairing || new Date(pairing.expires_at).getTime() < Date.now() || (pairing.used_at && !existing)) {
    return fail('pairing_code_invalid', 'Mã ghép sai, đã dùng hoặc đã hết hạn 5 phút. Tạo mã mới trong WMS.', 401);
  }
  const ownerUserId = pairing.user_id || pairing.created_by;
  const ownerEmail = pairing.user_email || pairing.created_by_email;
  if (!ownerUserId) return fail('pairing_code_no_owner', 'Mã ghép không gắn người dùng WMS.', 401);
  if (existing && existing.user_id !== ownerUserId) return fail('device_token_owner_mismatch', 'Thiết bị đã ghép với người dùng khác.', 409);
  const now = new Date().toISOString();
  await admin.from('nhanh_extension_devices').update({ status: 'revoked', revoked_at: now, ready: false, updated_at: now })
    .eq('business_id', BUSINESS_ID).eq('user_id', ownerUserId).eq('status', 'active').neq('token_hash', tokenHash);
  let device = existing;
  const fields = {
    business_id: BUSINESS_ID, user_id: ownerUserId, user_email: ownerEmail,
    device_name: String(body?.deviceName || 'Chrome Nhanh device').slice(0, 120),
    extension_version: String(body?.extensionVersion || '').slice(0, 32) || null,
    status: 'active', paired_at: existing?.paired_at || now, last_seen_at: now,
    revoked_at: null, updated_at: now,
  };
  if (existing) {
    const { data } = await admin.from('nhanh_extension_devices').update(fields).eq('id', existing.id).select('*').single();
    device = data;
  } else {
    const { data, error } = await admin.from('nhanh_extension_devices')
      .insert({ ...fields, token_hash: tokenHash }).select('*').single();
    if (error || !data) return fail('device_pair_failed', 'Không ghép được thiết bị. Kiểm tra migration extension executor.', 500);
    device = data;
  }
  await admin.from('nhanh_web_pairing_codes').update({ used_at: now }).eq('id', pairing.id);
  await audit(admin, { id: ownerUserId, email: ownerEmail } as EdgeUser, 'extension_device_paired', { deviceId: device.id, extensionVersion: device.extension_version });
  return json({ ok: true, device: publicDevice(device), userId: ownerUserId, userEmail: ownerEmail });
}
async function actionDeviceHeartbeat(admin: any, body: any) {
  const auth = await deviceFromToken(admin, body);
  if (!auth) return fail('device_not_paired', 'Thiết bị chưa ghép hoặc đã bị thu hồi.', 401);
  const now = new Date().toISOString();
  const ready = body?.ready === true;
  const { data } = await admin.from('nhanh_extension_devices').update({
    ready, has_nhanh_tab: body?.hasNhanhTab === true,
    has_add_return_tab: body?.hasAddReturnTab === true,
    has_captured_csrf: body?.hasCapturedCsrf === true,
    referer_app_id: validNhanhRefererAppId(body?.refererAppId),
    extension_version: String(body?.extensionVersion || '').slice(0, 32) || auth.device.extension_version,
    last_seen_at: now, last_ready_at: ready ? now : auth.device.last_ready_at, updated_at: now,
  }).eq('id', auth.device.id).select('*').single();
  return json({ ok: true, device: publicDevice(data || auth.device) });
}
async function actionDeviceClaim(admin: any, body: any) {
  const auth = await deviceFromToken(admin, body);
  if (!auth) return fail('device_not_paired', 'Thiết bị chưa ghép hoặc đã bị thu hồi.', 401);
  const now = new Date();
  await admin.from('nhanh_extension_devices').update({ last_seen_at: now.toISOString(), updated_at: now.toISOString() }).eq('id', auth.device.id);
  const { data: stale } = await admin.from('nhanh_extension_jobs').select('*')
    .eq('user_id', auth.device.user_id).eq('status', 'claimed').lt('lease_expires_at', now.toISOString()).limit(20);
  for (const job of stale || []) {
    if (job.action === 'tick') {
      await admin.from('nhanh_extension_jobs').update({ status: 'unknown', finished_at: now.toISOString(), updated_at: now.toISOString(), error: { code: 'claim_lease_expired' } }).eq('id', job.id);
      if (job.tick_job_id) await updateJob(admin, job.tick_job_id, { status: 'unknown', amendment_phase: 'unknown', last_error_code: 'extension_lease_expired', last_error_message: 'Extension mất kết nối sau khi nhận job tick; chưa rõ Nhanh đã ghi hay chưa. Không tự gửi lại.' });
    } else {
      await admin.from('nhanh_extension_jobs').update({ status: 'queued', lease_expires_at: null, updated_at: now.toISOString() }).eq('id', job.id);
    }
  }
  await admin.from('nhanh_extension_jobs').update({ status: 'expired', finished_at: now.toISOString(), updated_at: now.toISOString() })
    .eq('user_id', auth.device.user_id).eq('status', 'queued').lt('expires_at', now.toISOString());
  // Claim batch: limit toi da 5 (mac dinh 1 nhu cu). Tra jobs[] kem job
  // don dau tien de extension cu van doc duoc.
  const limitRaw = Number(body?.limit);
  const limit = Number.isFinite(limitRaw) ? Math.min(5, Math.max(1, Math.floor(limitRaw))) : 1;
  const { data: candidates } = await admin.from('nhanh_extension_jobs').select('*')
    .eq('user_id', auth.device.user_id).eq('device_id', auth.device.id).eq('status', 'queued')
    .gt('expires_at', now.toISOString()).order('created_at', { ascending: true }).limit(limit);
  if (!candidates?.length) return json({ ok: true, job: null, jobs: [] });
  // Lease dai hon theo batch: job doc song song nhung tick chay tuan tu
  // sau, lease 2 phut cua job don khong du cho tick cuoi batch.
  const lease = new Date(Date.now() + (2 + (limit - 1) * 2) * 60 * 1000).toISOString();
  const jobs = [];
  for (const candidate of candidates) {
    const { data: claimed } = await admin.from('nhanh_extension_jobs').update({
      status: 'claimed', attempts: Number(candidate.attempts || 0) + 1,
      claimed_at: now.toISOString(), lease_expires_at: lease, updated_at: now.toISOString(),
    }).eq('id', candidate.id).eq('status', 'queued').select('*').maybeSingle();
    if (!claimed) continue; // job vua bi claim/doi trang thai o noi khac
    const signature = await hmacHex(auth.token, `${claimed.id}|${claimed.action}|${claimed.payload_hash}|${claimed.expires_at}`);
    jobs.push({
      id: claimed.id, action: claimed.action, payload: claimed.payload,
      payloadHash: claimed.payload_hash, signature, expiresAt: claimed.expires_at,
    });
  }
  return json({ ok: true, job: jobs[0] || null, jobs });
}
async function actionDeviceJobResult(admin: any, body: any) {
  const auth = await deviceFromToken(admin, body);
  if (!auth) return fail('device_not_paired', 'Thiết bị chưa ghép hoặc đã bị thu hồi.', 401);
  const jobId = String(body?.jobId || '');
  const { data: job } = await admin.from('nhanh_extension_jobs').select('*').eq('id', jobId).maybeSingle();
  if (!job || job.user_id !== auth.device.user_id || job.device_id !== auth.device.id) return fail('extension_job_not_found', 'Không tìm thấy job của thiết bị này.', 404);
  if (['succeeded','failed','expired','cancelled'].includes(job.status)) return json({ ok: true, duplicate: true, status: job.status });
  if (job.status === 'unknown' && job.error?.code !== 'claim_lease_expired') return json({ ok: true, duplicate: true, status: job.status });
  const status = ['succeeded','failed','unknown'].includes(body?.status) ? body.status : 'failed';
  const result = sanitizeExtensionValue(body?.result || null);
  const error = sanitizeExtensionValue(body?.error || null);
  if (result && typeof result === 'object' && 'meta' in result) result.meta = sanitizeJobMeta(result.meta);
  if (result && typeof result === 'object' && 'lookupMeta' in result) result.lookupMeta = sanitizeJobMeta(result.lookupMeta);
  if (result && typeof result === 'object' && 'historiesMeta' in result) result.historiesMeta = sanitizeJobMeta(result.historiesMeta);
  if (error && typeof error === 'object' && 'meta' in error) error.meta = sanitizeJobMeta(error.meta);
  const now = new Date().toISOString();
  await admin.from('nhanh_extension_jobs').update({
    status, result, error, finished_at: now, updated_at: now, lease_expires_at: null,
  }).eq('id', job.id);
  await admin.from('nhanh_extension_devices').update({ last_seen_at: now, updated_at: now }).eq('id', auth.device.id);
  const actor = { id: job.user_id, email: job.user_email } as EdgeUser;
  if (job.tick_job_id && job.action === 'tick') {
    const { data: tickJob } = await admin.from('nhanh_return_tick_jobs').select('*').eq('id', job.tick_job_id).maybeSingle();
    if (tickJob) {
      const returnOrderId = result?.returnOrderId ? String(result.returnOrderId) : null;
      if (status === 'succeeded') {
        await updateJob(admin, tickJob.id, { status: 'ticked', nhanh_return_order_id: returnOrderId, verified_at: now, last_error_code: null, last_error_message: null, ...(tickJob.job_kind === 'amendment' ? { amendment_phase: 'done' } : {}) });
      } else if (status === 'unknown' && ['verify_not_found','amendment_unknown','amendment_add_failed_after_remove'].includes(error?.code)
        && amendmentFullReturnComplete(tickJob, result?.records || [])) {
        await updateJob(admin, tickJob.id, { status: 'ticked', nhanh_return_order_id: returnOrderId || tickJob.nhanh_return_order_id, verified_at: now, last_error_code: null, last_error_message: null, ...(tickJob.job_kind === 'amendment' ? { amendment_phase: 'done' } : {}) });
      } else if (status === 'unknown') {
        await updateJob(admin, tickJob.id, { status: 'unknown', nhanh_return_order_id: returnOrderId || tickJob.nhanh_return_order_id, last_error_code: error?.code || 'tick_unknown', last_error_message: tickJob.job_kind === 'amendment' ? 'Tick bổ sung chưa rõ kết quả; đơn có thể đã bỏ cũ trên Nhanh. Kiểm tra lịch sử trước khi thử lại.' : 'Chưa rõ kết quả tick trên Nhanh. Không tự gửi lại.', ...(tickJob.job_kind === 'amendment' ? { amendment_phase: sanitizeAmendmentPhase(result?.amendmentPhase) } : {}) });
      } else if (error?.code === 'already_ticked_on_nhanh' && tickJob.job_kind !== 'amendment') {
        await updateJob(admin, tickJob.id, { status: 'already_ticked', last_error_code: error.code, last_error_message: 'Đã tick hoàn trước đó. Lên Nhanh xóa cũ rồi thêm mới.' });
      } else {
        await updateJob(admin, tickJob.id, { status: 'failed', last_error_code: error?.code || 'extension_tick_failed', last_error_message: (error?.messages || []).join('; ').slice(0, 500) || 'Extension/Nhanh từ chối tick hoàn.' });
      }
      await scanHistory(admin, actor, {
        job_id: tickJob.id, scanned_code: tickJob.scanned_code, scan_kind: tickJob.scan_kind,
        original_order_id: tickJob.original_order_id, return_id: tickJob.return_id,
        channel: tickJob.channel, depot_id: tickJob.depot_id, carrier_key: tickJob.carrier_key,
        handover_id: tickJob.handover_id,
        result: status === 'succeeded' ? 'ticked' : status === 'unknown' ? 'unknown' : error?.code === 'already_ticked_on_nhanh' ? 'already_ticked_blocked' : 'failed',
        detail: { nhanhReturnOrderId: returnOrderId, extensionJobId: job.id, errorCode: error?.code || null },
      });
      await audit(admin, actor, 'extension_tick_result', { jobId: tickJob.id, extensionJobId: job.id, status, nhanhReturnOrderId: returnOrderId });
    }
  }
  // Retry: histories precheck xong va chua co ban ghi -> xep job tick noi tiep.
  if (job.action === 'histories' && job.purpose === 'retry_precheck' && status === 'succeeded' && job.tick_job_id) {
    const records = Array.isArray(result?.records) ? result.records : [];
    const { data: tickJob } = await admin.from('nhanh_return_tick_jobs').select('*').eq('id', job.tick_job_id).maybeSingle();
    if (tickJob?.job_kind === 'amendment') {
      const rows = records.filter((r: any) => [16,17].includes(Number(r.typeId)));
      const expectedReturn = (tickJob.manifest || []).reduce((sum: number, l: any) => sum + Number(l.received || 0), 0);
      const expectedLost = (tickJob.manifest || []).reduce((sum: number, l: any) => sum + Number(l.lost || 0), 0);
      const returnQty = rows.filter((r: any) => Number(r.typeId) === 16).reduce((sum: number, r: any) => sum + Number(r.totalQuantity || 0), 0);
      const lostQty = rows.filter((r: any) => Number(r.typeId) === 17).reduce((sum: number, r: any) => sum + Number(r.totalQuantity || 0), 0);
      const cumulativeMatch = ((returnQty === expectedReturn && lostQty === expectedLost && rows.length > 0) || amendmentFullReturnComplete(tickJob, records));
      if (cumulativeMatch) {
        await updateJob(admin, tickJob.id, { status: 'ticked', verified_at: now, amendment_phase: 'done', last_error_code: null, last_error_message: null });
      } else if (job.context?.confirmUnknownRetry !== true && tickJob.status === 'unknown') {
        await updateJob(admin, tickJob.id, { status: 'unknown', last_error_code: 'unknown_retry_needs_confirm' });
      } else {
        const payload = {
          appId: Number(tickJob.app_id), orderId: Number(tickJob.original_order_id),
          handoverId: null, lines: tickJob.manifest || [], businessId: BUSINESS_ID,
          amendment: { allowRemovedBaseline: (tickJob.status === 'unknown' && job.context?.confirmUnknownRetry === true) || ((tickJob.baseline_manifest || []).reduce((sum: number, l: any) => sum + Number(l.received || 0) + Number(l.lost || 0), 0) === 0), removeWhenClean: (tickJob.baseline_manifest || []).reduce((sum: number, l: any) => sum + Number(l.received || 0) + Number(l.lost || 0), 0) === 0 && tickJob.status !== 'unknown', expectedBaseline: { returnQty: (tickJob.baseline_manifest || []).reduce((sum: number, l: any) => sum + Number(l.received || 0), 0), lostQty: (tickJob.baseline_manifest || []).reduce((sum: number, l: any) => sum + Number(l.lost || 0), 0) }, removeLines: (tickJob.manifest || []).map((l: any) => ({
            orderProductId: l.orderProductId, productId: l.productId, quantity: l.quantity,
            received: 0, lost: 0, receipt: l.quantity, price: l.price, status: 0,
          })) },
        };
        const created = await createExtensionJob(admin, actor, 'tick', payload, {
          tickJobId: tickJob.id, parentJobId: job.id, purpose: 'tick_retry',
        });
        if (!('error' in created)) {
          await updateJob(admin, tickJob.id, { status: 'sending', attempts: Number(tickJob.attempts || 0) + 1, sent_at: now, extension_device_id: auth.device.id, session_user_id: actor.id, amendment_phase: 'queued' });
        }
      }
    } else {
    const found = tickJob && (records.some((r: any) =>
      (tickJob.nhanh_return_order_id && String(r.id) === String(tickJob.nhanh_return_order_id)) ||
      (tickJob.status === 'unknown' && [16,17].includes(Number(r.typeId))))
      || (tickJob.status === 'unknown' && originalCompletedRecord(records, tickJob.original_order_id)));
    if (tickJob && found) {
      await updateJob(admin, tickJob.id, { status: 'ticked', verified_at: now });
    } else if (tickJob && records.some((r: any) => Number(r.typeId) === 16)) {
      await updateJob(admin, tickJob.id, { status: 'already_ticked', last_error_code: 'already_ticked_on_nhanh' });
    } else if (tickJob && job.context?.confirmUnknownRetry !== true && tickJob.status === 'unknown') {
      await updateJob(admin, tickJob.id, { status: 'unknown', last_error_code: 'unknown_retry_needs_confirm' });
    } else if (tickJob) {
      const payload = {
        appId: Number(tickJob.app_id), orderId: Number(tickJob.original_order_id),
        handoverId: tickJob.handover_id ? Number(tickJob.handover_id) : null,
        lines: tickJob.manifest || [], businessId: BUSINESS_ID,
        // Records precheck vua doc: tick job tai dung neu con tuoi <=10s
        // luc extension chay (extension tu kiem lai tuoi), bo 1 vong doc.
        beforeRecords: sanitizeHistoryRecordsInput(records),
        historiesAt: Number(result?.historiesAt) || Date.now(),
        beforeRecordsOrderId: Number(tickJob.original_order_id),
      };
      const created = await createExtensionJob(admin, actor, 'tick', payload, {
        tickJobId: tickJob.id, parentJobId: job.id, purpose: 'tick_retry',
      });
      if (!('error' in created)) {
        await updateJob(admin, tickJob.id, { status: 'sending', attempts: Number(tickJob.attempts || 0) + 1, sent_at: now, extension_device_id: auth.device.id, session_user_id: actor.id });
      }
    }
    }
  }
  return json({ ok: true, status });
}

// Progress giua job tick: extension bao ma hoan da ro (ticked_unverified)
// truoc khi verify histories xong. Chi ghi progress + tick job
// 'verifying'; ket luan cuoi van qua deviceJobResult. Job da ket thuc thi
// bo qua (khong ghi de ket qua cuoi).
async function actionDeviceJobProgress(admin: any, body: any) {
  const auth = await deviceFromToken(admin, body);
  if (!auth) return fail('device_not_paired', 'Thiết bị chưa ghép hoặc đã bị thu hồi.', 401);
  const jobId = String(body?.jobId || '');
  const progressIn = body?.progress && typeof body.progress === 'object' ? body.progress : {};
  const returnOrderId = String(progressIn.returnOrderId || '').trim();
  if (progressIn.code !== 'ticked_unverified' || !/^[A-Za-z0-9_-]{1,64}$/.test(returnOrderId)) {
    return fail('progress_invalid', 'Progress không hợp lệ.', 400);
  }
  const { data: job } = await admin.from('nhanh_extension_jobs').select('*').eq('id', jobId).maybeSingle();
  if (!job || job.user_id !== auth.device.user_id || job.device_id !== auth.device.id) {
    return fail('extension_job_not_found', 'Không tìm thấy job của thiết bị này.', 404);
  }
  if (['succeeded','failed','unknown','expired','cancelled'].includes(job.status)) {
    return json({ ok: true, duplicate: true, status: job.status });
  }
  const now = new Date().toISOString();
  const progress = { code: 'ticked_unverified', returnOrderId, at: now };
  await admin.from('nhanh_extension_jobs').update({
    result: { ...(job.result && typeof job.result === 'object' ? job.result : {}), progress },
    updated_at: now,
  }).eq('id', job.id);
  if (job.tick_job_id && job.action === 'tick') {
    const { data: tickJob } = await admin.from('nhanh_return_tick_jobs').select('*').eq('id', job.tick_job_id).maybeSingle();
    if (tickJob && ['queued','sending','verifying'].includes(tickJob.status)) {
      await updateJob(admin, tickJob.id, { status: 'verifying', nhanh_return_order_id: returnOrderId });
    }
  }
  return json({ ok: true, progress });
}

// Tu mapping bien ban hom nay tu danh sach Nhanh vua lay: het ngay tu
// chuyen, khong giu ID cu. Moi to hop kenh+kho+HVC chi 1 dong active
// ngay hom nay; trung bien ban thi derive da chon moi nhat.
async function syncDailyHandoverMappings(admin: any, user: EdgeUser, channel: string, handovers: any[]) {
  const derived = deriveDailyHandoverMappings(handovers || [], channel);
  const nowIso = new Date().toISOString();
  const { data: existingRows } = await admin.from('nhanh_return_handover_mappings')
    .select('*').eq('channel', channel).order('created_at', { ascending: false });
  const existing = existingRows || [];
  const keepIds = new Set<string>();
  for (const m of derived.mappings) {
    const sameCombo = existing.filter((r: any) => Number(r.depot_id) === m.depot_id && r.carrier_key === m.carrier_key);
    const sameDay = sameCombo.filter((r: any) => String(r.session_date || '').slice(0, 10) === derived.dateKey);
    const row = {
      channel, app_id: m.app_id, depot_id: m.depot_id, depot_label: m.depot_label,
      carrier_key: m.carrier_key, handover_id: m.handover_id, handover_label: m.handover_label,
      session_date: derived.dateKey, valid_from: m.valid_from, valid_until: m.valid_until,
      status: 'active',
      note: m.duplicateCount > 1
        ? `auto-daily; trung ${m.duplicateCount} bien ban (${m.candidateIds.join(',')}), chon moi nhat`
        : 'auto-daily',
      updated_by: user.id, updated_by_email: user.email ?? null, updated_at: nowIso,
    };
    let saved: any = null;
    if (sameDay.length) {
      const target = sameDay[0];
      const { data } = await admin.from('nhanh_return_handover_mappings')
        .update(row).eq('id', target.id).select('*').single();
      saved = data || target;
      // Chong trung: xoa han cac dong cung to hop + cung ngay con lai.
      const dupIds = sameDay.slice(1).map((r: any) => r.id);
      if (dupIds.length) await admin.from('nhanh_return_handover_mappings').delete().in('id', dupIds);
    } else {
      const { data, error } = await admin.from('nhanh_return_handover_mappings')
        .insert({ ...row, created_by: user.id, created_by_email: user.email ?? null })
        .select('*').single();
      if (error) {
        // Unique index combo+ngay: nguoi khac vua auto-map cung luc thi
        // doc lai va cap nhat dong do, khong tao trung.
        const { data: raced } = await admin.from('nhanh_return_handover_mappings').select('*')
          .eq('channel', channel).eq('depot_id', m.depot_id).eq('carrier_key', m.carrier_key)
          .eq('session_date', derived.dateKey).maybeSingle();
        if (raced) {
          const { data: upd } = await admin.from('nhanh_return_handover_mappings')
            .update(row).eq('id', raced.id).select('*').single();
          saved = upd || raced;
        }
      } else saved = data;
    }
    if (saved?.id) keepIds.add(saved.id);
  }
  // Mapping kenh nay khong thuoc hom nay / to hop hom nay khong con bien
  // ban thi het hieu luc ngay, khong de ID hom qua lot vao tick.
  const staleIds = existing.filter((r: any) => !keepIds.has(r.id)).map((r: any) => r.id);
  if (staleIds.length) {
    await admin.from('nhanh_return_handover_mappings')
      .update({ status: 'expired', updated_by: user.id, updated_by_email: user.email ?? null, updated_at: nowIso })
      .in('id', staleIds);
  }
  const { data: mappings } = await admin.from('nhanh_return_handover_mappings').select('*')
    .order('session_date', { ascending: false }).order('channel').order('depot_id').order('carrier_key')
    .limit(100);
  await audit(admin, user, 'handover_auto_mapped', {
    channel, dateKey: derived.dateKey,
    mapped: derived.mappings.map((m: any) => ({ depotId: m.depot_id, carrierKey: m.carrier_key, handoverId: m.handover_id, duplicateCount: m.duplicateCount })),
    duplicates: derived.duplicates.length, ignored: derived.ignored.length,
  });
  return {
    mappings: mappings || [],
    autoMapping: {
      channel, dateKey: derived.dateKey, mappedCount: derived.mappings.length,
      duplicates: derived.duplicates.map((m: any) => ({
        depotId: m.depot_id, carrierKey: m.carrier_key,
        chosenHandoverId: m.handover_id, candidateIds: m.candidateIds,
      })),
      ignoredCount: derived.ignored.length,
    },
  };
}

async function actionExtensionJobStatus(admin: any, user: EdgeUser, body: any) {
  let jobId = String(body?.extensionJobId || body?.jobId || '');
  let job: any = null;
  for (let depth = 0; depth < 5; depth++) {
    const { data } = await admin.from('nhanh_extension_jobs').select('*').eq('id', jobId).maybeSingle();
    job = data;
    if (!job) return fail('extension_job_not_found', 'Không tìm thấy việc extension.', 404);
    if (job.user_id !== user.id && !isOwnerUser(user)) return fail('forbidden', 'Job thuộc PC của người khác.', 403);
    const { data: child } = await admin.from('nhanh_extension_jobs').select('*')
      .eq('parent_job_id', job.id).order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (!child) break;
    jobId = child.id;
  }
  if (['queued','claimed'].includes(job.status)) {
    const progress = job.result?.progress;
    if (progress?.code === 'ticked_unverified' && progress.returnOrderId) {
      // Bao UI som: ma hoan da ro, verify histories dang chay nen. Van
      // pending de FE poll tiep toi ket luan cuoi (succeeded/unknown).
      return json({
        ok: true, pending: true, status: job.status, extensionJobId: job.id,
        jobId: job.tick_job_id || undefined,
        message: `Đã tick hoàn trên Nhanh (mã hoàn ${String(progress.returnOrderId).slice(0, 64)}), đang xác minh lịch sử...`,
        progress: { code: 'ticked_unverified', returnOrderId: String(progress.returnOrderId).slice(0, 64), at: progress.at || null },
      });
    }
    return json({ ok: true, pending: true, status: job.status, extensionJobId: job.id, jobId: job.tick_job_id || undefined, message: 'Đang chờ PC chính chủ xử lý bằng phiên Nhanh của chính bạn.' });
  }
  let result: any = job.result || {};
  if (job.action === 'loadhandovers' && job.status === 'succeeded') {
    const handovers = (result.handovers || []).map((h: any) => ({ ...h, carrierKey: carrierKeyFromName(h.carrierName || h.label) }));
    const channel = String(job.context?.channel || APP_ID_TO_CHANNEL[Number(job.context?.appId || job.payload?.appId)] || '');
    const synced = channel && RETURN_CHANNELS[channel]
      ? await syncDailyHandoverMappings(admin, user, channel, handovers)
      : { mappings: [], autoMapping: null };
    result = { ok: true, handovers, mappings: synced.mappings, autoMapping: synced.autoMapping };
  } else if (job.action === 'inspect' && job.status === 'succeeded') {
    // Composite lookup+histories: tra shape gop de FE dung 1 lan goi.
    // Thu tu ket luan: histories loi -> dung an toan (khong tick);
    // type16/17+bien ban -> da tick; lookup loi -> bao loi lookup.
    const order = result.order || null;
    if (order?.carrier) order.carrier = { ...order.carrier, carrierKey: carrierKeyFromName(order.carrier.name) };
    const records = Array.isArray(result.records) ? result.records : [];
    const historiesAt = Number(result.historiesAt) || null;
    const receipt = records.find((r: any) => Number(r.typeId) === 16)
      || records.find((r: any) => Number(r.typeId) === 17 && Number(r.handoverId || 0) > 0);
    if (result.historiesError || !Array.isArray(result.records)) {
      result = {
        ok: false, code: 'return_history_check_failed',
        error: (result.historiesError?.messages || [])[0] || 'Không đọc được lịch sử hoàn trên Nhanh nên WMS dừng an toàn, chưa tick.',
        order, records: [], historiesAt: null,
        lookupError: result.lookupError || null, historiesError: result.historiesError || null,
      };
    } else if (receipt) {
      const prior = { source: 'nhanh_history', jobId: null, status: Number(receipt.typeId) === 17 ? 'Đơn tick mất hàng' : (receipt.statusName || 'Đã tick hoàn'), returnOrderId: receipt.id || null, handoverId: receipt.handoverId || null, tickedAt: receipt.createdAt || null, tickedBy: receipt.createdBy || null, records };
      const amendment = order?.id ? await latestAmendmentBaseline(admin, Number(order.id), records) : null;
      result = amendment && order
        ? { ok: true, order, alreadyTicked: true, amendment, priorTick: prior, records, historiesAt }
        : { ok: false, code: 'already_ticked_on_nhanh', error: 'Đã tick hoàn trước đó. Baseline tick trước không khớp Nhanh nên chưa tick bổ sung tự động.', priorTick: prior, order, records, historiesAt };
    } else if (result.lookupError || !order) {
      result = {
        ok: false, code: 'nhanh_lookup_failed',
        error: (result.lookupError?.messages || [])[0] || 'Không tra cứu được đơn trên Nhanh.',
        order: null, records, historiesAt, alreadyTicked: false,
        lookupError: result.lookupError || null,
      };
    } else {
      const amendment = order?.id ? await latestAmendmentBaseline(admin, Number(order.id), records) : null;
      result = amendment
        ? { ok: true, order, alreadyTicked: true, amendment, records, historiesAt }
        : { ok: true, order, alreadyTicked: false, records, historiesAt };
    }
  } else if (job.action === 'lookup' && job.status === 'succeeded') {
    const order = result.order || {};
    if (order.carrier) order.carrier = { ...order.carrier, carrierKey: carrierKeyFromName(order.carrier.name) };
    result = { ok: true, order };
  } else if (job.action === 'histories' && job.purpose === 'check_already_ticked' && job.status === 'succeeded') {
    const records = (result.records || []).filter((r: any) => [16,17].includes(Number(r.typeId)));
    // Type 16 = da tick hoan. Type 17 kem bien ban = da tick mat/den bu
    // va da vao bien ban khac -> chan tick chong. Type 17 khong bien ban
    // co the la ban ghi Nhanh tao san, khong tu chan.
    const receipt = records.find((r: any) => Number(r.typeId) === 16)
      || records.find((r: any) => Number(r.typeId) === 17 && Number(r.handoverId || 0) > 0);
    if (receipt) {
      const prior = { source: 'nhanh_history', jobId: null, status: Number(receipt.typeId) === 17 ? 'Đơn tick mất hàng' : (receipt.statusName || 'Đã tick hoàn'), returnOrderId: receipt.id || null, handoverId: receipt.handoverId || null, tickedAt: receipt.createdAt || null, tickedBy: receipt.createdBy || null, records };
      const amendment = job.payload?.orderId ? await latestAmendmentBaseline(admin, Number(job.payload.orderId), records) : null;
      result = amendment
        ? { ok: true, alreadyTicked: true, amendment, priorTick: prior, records }
        : { ok: false, code: 'already_ticked_on_nhanh', error: 'Đã tick hoàn trước đó. Baseline tick trước không khớp Nhanh nên chưa tick bổ sung tự động.', priorTick: prior, records };
    } else {
      const amendment = job.payload?.orderId ? await latestAmendmentBaseline(admin, Number(job.payload.orderId), records) : null;
      result = amendment
        ? { ok: true, alreadyTicked: true, amendment, records }
        : { ok: true, alreadyTicked: false, records };
    }
  } else if (job.tick_job_id) {
    let { data: tickJob } = await admin.from('nhanh_return_tick_jobs').select('*').eq('id', job.tick_job_id).maybeSingle();
    const records = result.records || [];
    if (tickJob?.status === 'unknown' && ['verify_not_found','amendment_unknown','amendment_add_failed_after_remove'].includes(job.error?.code)
      && amendmentFullReturnComplete(tickJob, records)) {
      const now = new Date().toISOString();
      await updateJob(admin, tickJob.id, { status: 'ticked', verified_at: now, last_error_code: null, last_error_message: null, ...(tickJob.job_kind === 'amendment' ? { amendment_phase: 'done' } : {}) });
      tickJob = { ...tickJob, status: 'ticked', verified_at: now, last_error_code: null, last_error_message: null };
    }
    if (job.status === 'succeeded' || tickJob?.status === 'ticked') {
      const manifest = Array.isArray(tickJob?.manifest) ? tickJob.manifest : [];
      const lostOnly = manifest.length > 0
        && manifest.every((l: any) => Number(l.received || 0) === 0)
        && manifest.some((l: any) => Number(l.lost || 0) > 0);
      result = {
        ok: true,
        code: tickJob?.job_kind === 'amendment' ? 'amendment_ticked' : lostOnly ? 'lost_ticked' : 'ticked',
        note: lostOnly ? 'Đơn tick mất hàng' : undefined,
        job: publicJob(tickJob), histories: records,
      };
    } else if (job.status === 'unknown' || tickJob?.status === 'unknown') {
      result = { ok: false, code: tickJob?.last_error_code === 'unknown_retry_needs_confirm' ? 'unknown_retry_needs_confirm' : 'tick_unknown', error: tickJob?.last_error_code === 'unknown_retry_needs_confirm' ? 'Job chưa rõ kết quả và chưa thấy bản ghi hoàn khi đọc lại. Xác nhận đã kiểm tra tay trên Nhanh rồi mới gửi lại.' : 'Chưa rõ kết quả tick trên Nhanh. Kiểm tra lịch sử trước khi thử lại.', job: publicJob(tickJob), histories: records };
    } else if (job.error?.code === 'already_ticked_on_nhanh' || tickJob?.status === 'already_ticked') {
      const receipt = records.find((r: any) => Number(r.typeId) === 16) || records[0] || {};
      const prior = { source: 'nhanh_history', jobId: tickJob?.id || null, status: receipt.statusName || 'Đã tick hoàn', returnOrderId: receipt.id || tickJob?.nhanh_return_order_id || null, handoverId: receipt.handoverId || tickJob?.handover_id || null, tickedAt: receipt.createdAt || tickJob?.verified_at || tickJob?.created_at || null, tickedBy: receipt.createdBy || tickJob?.created_by_email || null, records };
      result = { ok: false, code: 'already_ticked_on_nhanh', error: 'Đã tick hoàn trước đó. Lên Nhanh xóa cũ rồi thêm mới.', priorTick: prior, records, job: publicJob(tickJob) };
    } else {
      result = { ok: false, code: job.error?.code || 'extension_job_failed', error: (job.error?.messages || [])[0] || 'Extension trên PC chính chủ báo job thất bại.', messages: job.error?.messages || [], job: publicJob(tickJob), histories: records };
    }
  } else if (job.status !== 'succeeded') {
    result = { ok: false, code: job.error?.code || 'extension_job_failed', error: (job.error?.messages || [])[0] || 'Extension trên PC chính chủ báo job thất bại.', messages: job.error?.messages || [] };
  } else if (result.ok == null) result = { ok: true, ...result };
  // Job failed/unknown: kem meta an toan tu job.error de FE/chan doan
  // biet co che/HTTP/ma Nhanh/kenh, khong lo cookie/CSRF.
  if (['failed', 'unknown'].includes(job.status)) {
    const meta = sanitizeJobMeta(job.error?.meta);
    if (meta && result && typeof result === 'object') result = { ...result, meta };
  }
  return json({ ok: true, pending: false, status: job.status, extensionJobId: job.id, jobId: job.tick_job_id || undefined, result });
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
  const device = await getActiveDevice(admin, user.id);
  const { data: mappings } = await admin
    .from('nhanh_return_handover_mappings')
    .select('*')
    .order('session_date', { ascending: false })
    .order('channel')
    .order('depot_id')
    .order('carrier_key')
    .limit(100);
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
    device: publicDevice(device),
    ...(owner ? { sessions, devices: await (async () => { const { data } = await admin.from('nhanh_extension_devices').select('*').eq('business_id', BUSINESS_ID).eq('status','active').order('paired_at',{ascending:false}).limit(100); return (data||[]).map(publicDevice); })() } : {}),
    isOwner: owner,
    // Can flags gom 1 object cho FE moi + field phang cho FE cu.
    can: {
      process: canProcess(user),
      restrictedManage: canManageRestricted(user),
      restrictedOverride: canOverrideRestricted(user),
      sessionManage: canManageSession(user),
      deviceManage: canManageSession(user),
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


async function actionCheck(admin: any, user: EdgeUser) {
  if (!canManageSession(user)) return fail('forbidden', 'Bạn không có quyền kiểm tra PC/extension của chính mình.', 403);
  const device = await getActiveDevice(admin, user.id);
  if (!device) return fail('extension_not_paired', 'Bạn chưa ghép PC/extension của chính mình.', 409, { device: publicDevice(null) });
  const pub = publicDevice(device);
  return json({ ok: pub.ready, result: pub.ready ? 'ready' : 'not_ready', device: pub, session: pub,
    ...(pub.ready ? {} : { code: 'extension_not_ready', error: 'PC chính chủ chưa sẵn sàng: mở Chrome, bật extension và đăng nhập Nhanh.' }) });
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
  if (!canManageSession(user)) return fail('forbidden', 'Bạn không có quyền thu hồi PC/extension của chính mình.', 403);
  const device = await getActiveDevice(admin, user.id);
  const now = new Date().toISOString();
  if (device) await admin.from('nhanh_extension_devices').update({ status:'revoked', ready:false, revoked_at:now, updated_at:now }).eq('id', device.id);
  const session = await getOwnSession(admin, user.id);
  if (session && session.status !== 'revoked') await revokeSessionRow(admin, session);
  await audit(admin, user, 'extension_device_revoked', { deviceId: device?.id || null });
  return json({ ok: true, revoked: Boolean(device), device: publicDevice(null), session: publicDevice(null) });
}

// revokeUserSession {userId} (hoac {sessionId} cho phien cu khong ro chu):
// CHI Owner thu hoi phien cua nguoi khac. Idempotent: khong co phien dang
// song thi revoked=false.
async function actionRevokeUserSession(admin: any, user: EdgeUser, body: any) {
  if (!isOwnerUser(user)) {
    return fail('forbidden', 'Chỉ Owner mới thu hồi được phiên Nhanh của người khác.', 403);
  }
  const targetUserId = String(body?.userId || '').trim();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetUserId)) {
    const now = new Date().toISOString();
    await admin.from('nhanh_extension_devices').update({ status:'revoked', ready:false, revoked_at:now, updated_at:now })
      .eq('business_id', BUSINESS_ID).eq('user_id', targetUserId).eq('status','active');
  }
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
async function actionListHandovers(admin: any, user: EdgeUser, body: any = {}) {
  if (!canManageSession(user) || (!canProcessReturns(user) && !canManageMapping(user))) {
    return fail('forbidden', 'Bạn không có quyền xem biên bản hàng hoàn.', 403);
  }
  // Nhan appId hoac channel de extension khoa tab/form dung kenh; khong
  // gui thi giu payload cu {businessId} (tuong thich FE/extension cu).
  let appId: number | null = null;
  const channel = String(body?.channel || '').trim().toLowerCase();
  if (channel) {
    const channelInfo = RETURN_CHANNELS[channel];
    if (!channelInfo) return fail('invalid_channel', 'Kênh không hợp lệ (shopee/tiktok/lazada).');
    appId = channelInfo.appId;
  }
  if (body?.appId != null && body.appId !== '') {
    const bodyAppId = validNhanhRefererAppId(body.appId);
    if (!bodyAppId) return fail('invalid_app_id', 'appId kênh không hợp lệ.');
    if (appId && appId !== bodyAppId) return fail('invalid_app_id', 'appId không khớp kênh đã chọn.');
    appId = bodyAppId;
  }
  // Circuit-breaker loi quyen loadhandovers: job gan nhat hom nay (gio
  // VN) cua dung nguoi/thiet bi/kenh/phien ban extension da fail "khong
  // co quyen truy cap trang nay" thi khong tao job moi (tru force:true
  // tu nut bam tay). Cap nhat extension (doi phien ban) tu mo lai breaker
  // de ban sua duoc thu ngay. Extension con breaker 1 lan/phien Chrome.
  if (body?.force !== true) {
    const device = await getActiveDevice(admin, user.id);
    if (device) {
      const { validFrom } = vnDayWindow();
      const { data: recent } = await admin.from('nhanh_extension_jobs').select('*')
        .eq('user_id', user.id).eq('device_id', device.id).eq('action', 'loadhandovers')
        .gte('created_at', validFrom).order('created_at', { ascending: false }).limit(20);
      const latest = (recent || []).find((j: any) =>
        Number(j.payload?.appId || j.context?.appId || 0) === Number(appId || 0));
      if (latest && latest.status === 'failed'
          && isNhanhPermissionMessage(latest.error?.messages)
          && String(latest.context?.extensionVersion || '') === String(device.extension_version || '')) {
        return fail('handovers_permission_circuit_open',
          'Nhanh đã từ chối quyền xem danh sách biên bản hôm nay trên PC của bạn nên WMS tạm dừng hỏi lại để tránh spam lỗi. Kiểm tra quyền/đăng nhập lại Nhanh rồi bấm lấy biên bản thủ công để thử lại; tick vẫn dùng mapping biên bản hôm nay đã có (nếu có).',
          409, { circuitOpen: true, lastFailedAt: latest.finished_at || latest.created_at });
      }
    }
  }
  const payload = appId ? { businessId: BUSINESS_ID, appId } : { businessId: BUSINESS_ID };
  const created = await createExtensionJob(admin, user, 'loadhandovers', payload, {
    purpose: 'list_handovers',
    context: appId ? { appId, channel: channel || APP_ID_TO_CHANNEL[appId] || null } : {},
  });
  if ('error' in created) return created.error;
  return pendingExtensionResponse(created, 'Đang chờ PC chính chủ lấy danh sách biên bản từ Nhanh.');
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
  const day = vnDayWindow();
  const sessionDate = String(body?.sessionDate || day.dateKey).slice(0, 10);
  const row = {
    channel,
    app_id: channelInfo.appId,
    depot_id: depotId,
    depot_label: depotId === 180540 ? 'AMELIE' : 'LUNARA',
    carrier_key: carrierKey,
    handover_id: handoverId,
    handover_label: String(body?.handoverLabel || '').slice(0, 200) || null,
    session_date: sessionDate,
    valid_from: body?.validFrom || (sessionDate === day.dateKey ? day.validFrom : null),
    valid_until: body?.validUntil || (sessionDate === day.dateKey ? day.validUntil : null),
    status,
    note: String(body?.note || '').slice(0, 500) || null,
    updated_by: user.id,
    updated_by_email: user.email ?? null,
    updated_at: new Date().toISOString(),
  };
  // Chong trung: mot to hop + mot ngay chi mot dong. Luu lai thi cap
  // nhat dong cu (ke ca khi FE khong gui id), xoa cac dong trung con lai.
  const { data: sameRows } = await admin.from('nhanh_return_handover_mappings').select('*')
    .eq('channel', channel).eq('depot_id', depotId).eq('carrier_key', carrierKey)
    .eq('session_date', sessionDate).order('created_at', { ascending: false });
  const target = (sameRows || []).find((r: any) => String(r.id) === String(body?.id || '')) || (sameRows || [])[0] || null;
  let saved;
  if (target) {
    const { data, error } = await admin
      .from('nhanh_return_handover_mappings').update(row).eq('id', target.id).select('*').single();
    if (error) return fail('mapping_save_failed', 'Không lưu được mapping biên bản.', 500);
    saved = data;
    const dupIds = (sameRows || []).filter((r: any) => r.id !== target.id).map((r: any) => r.id);
    if (dupIds.length) await admin.from('nhanh_return_handover_mappings').delete().in('id', dupIds);
  } else if (body?.id) {
    const { data, error } = await admin
      .from('nhanh_return_handover_mappings').update(row).eq('id', body.id).select('*').single();
    if (error) return fail('mapping_save_failed', 'Không lưu được mapping biên bản.', 500);
    saved = data;
  } else {
    const { data, error } = await admin
      .from('nhanh_return_handover_mappings')
      .insert({ ...row, created_by: user.id, created_by_email: user.email ?? null })
      .select('*').single();
    if (error) return fail('mapping_save_failed', 'Không lưu được mapping biên bản (có thể vừa có người lưu cùng tổ hợp). Tải lại danh sách.', 500);
    saved = data;
  }
  await audit(admin, user, 'mapping_saved', { channel, depotId, carrierKey, handoverId, status });
  return json({ ok: true, mapping: saved });
}


async function actionDeleteMapping(admin: any, user: EdgeUser, body: any) {
  if (!canManageMapping(user)) {
    return fail('forbidden', 'Bạn không có quyền xóa mapping biên bản (returns.handover_mapping_manage).', 403);
  }
  const id = String(body?.id || '');
  if (!id) return fail('invalid_mapping_id', 'Thiếu mapping cần xóa.');
  const { data: existing } = await admin.from('nhanh_return_handover_mappings')
    .select('*').eq('id', id).maybeSingle();
  if (!existing) return fail('mapping_not_found', 'Mapping không còn tồn tại.', 404);
  const { error } = await admin.from('nhanh_return_handover_mappings').delete().eq('id', id);
  if (error) return fail('mapping_delete_failed', 'Không xóa được mapping biên bản.', 500);
  await audit(admin, user, 'mapping_deleted', {
    mappingId: id, channel: existing.channel, depotId: existing.depot_id,
    carrierKey: existing.carrier_key, handoverId: existing.handover_id,
    sessionDate: existing.session_date,
  });
  const { data: mappings } = await admin.from('nhanh_return_handover_mappings').select('*')
    .order('session_date', { ascending: false }).order('channel').order('depot_id').order('carrier_key').limit(100);
  return json({ ok: true, deletedId: id, mappings: mappings || [] });
}


// DB chua kip Nhanh: dong bo lang 1 don theo ID qua API chinh thuc roi
// frontend doc lai. Khong log/bao loi stale ra UI; that bai tra ok:false
// gon de frontend tiep tuc luong binh thuong.
async function actionSyncOrderById(admin: any, user: EdgeUser, body: any) {
  if (!canProcess(user)) return fail('forbidden', 'Bạn không có quyền bắn/tick hàng hoàn.', 403);
  const orderId = Number(body?.orderId);
  if (!Number.isInteger(orderId) || orderId <= 0) return json({ ok: false, code: 'invalid_order' });
  try {
    const { data: configs } = await admin.from('system_configs').select('key,value')
      .in('key', ['nhanh_app_id', 'nhanh_business_id', 'nhanh_access_token']);
    const cfg = Object.fromEntries((configs || []).map((c: any) => [c.key, c.value]));
    if (!cfg.nhanh_app_id || !cfg.nhanh_access_token) return json({ ok: false, code: 'sync_unavailable' });
    const res = await fetch(
      `https://pos.open.nhanh.vn/v3.0/order/list?appId=${encodeURIComponent(cfg.nhanh_app_id)}&businessId=${encodeURIComponent(cfg.nhanh_business_id || BUSINESS_ID)}`,
      {
        method: 'POST',
        headers: { Authorization: cfg.nhanh_access_token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ filters: { ids: [orderId] }, paginator: { size: 1 } }),
      },
    );
    const parsed = await res.json().catch(() => null);
    const rows = Array.isArray(parsed?.data) ? parsed.data : [];
    const order = rows.find((r: any) => Number(r?.info?.id) === orderId);
    if (!res.ok || Number(parsed?.code) !== 1 || !order) return json({ ok: false, code: 'sync_not_found' });
    const info = order.info || {};
    const carrier = order.carrier || {};
    const channel = order.channel || {};
    const ship = order.shippingAddress || {};
    const safeDate = (v: any) => {
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : null;
    };
    const payload: any = {
      id: String(orderId),
      status: Number(info.status || 0) || null,
      created_at: safeDate(info.createdAt) || new Date().toISOString(),
      carrier_code: carrier.carrierCode || '',
      carrier_name: carrier.carrierName || '',
      sale_channel: channel.saleChannel || null,
      created_by_name: info.createdBy?.name || info.createdByName || '',
      raw_data: order,
      ecom_order_id: channel.ecomOrderId || channel.appOrderId || null,
      depot_id: info.depotId || null,
      description: info.description || '',
      private_description: info.privateDescription || '',
      tracking_url: info.trackingUrl || '',
      traffic_source: channel.trafficSource?.name || channel.trafficSource || '',
    };
    if (safeDate(info.updatedAt)) payload.updated_at = safeDate(info.updatedAt);
    if (safeDate(info.packedAt)) payload.packed_at = safeDate(info.packedAt);
    if (Array.isArray(info.handoverIds) && info.handoverIds.length) payload.handover_ids = info.handoverIds.map(String);
    if (ship.name) payload.customer_name = ship.name;
    if (ship.mobile) payload.customer_phone = ship.mobile;
    if (ship.address) payload.customer_address = ship.address;
    const { error: upsertError } = await admin.from('orders').upsert(payload, { onConflict: 'id' });
    if (upsertError) return json({ ok: false, code: 'sync_write_failed' });
    if (Array.isArray(order.products)) {
      const products = order.products.map((prod: any) => ({
        order_id: String(orderId),
        product_id: prod.id == null || String(prod.id).trim() === '' ? null : String(prod.id).trim(),
        product_code: String(prod.code || prod.productCode || ''),
        product_name: prod.name || prod.productName || '',
        quantity: Number(prod.quantity || 0),
        price: Number(prod.price || 0),
      }));
      const withId = products.filter((r: any) => r.product_id);
      if (withId.length) {
        await admin.from('order_products').upsert(withId, { onConflict: 'order_id,product_id' });
        const keep = withId.map((r: any) => r.product_id);
        const { data: oldRows } = await admin.from('order_products').select('product_id').eq('order_id', String(orderId));
        const stale = (oldRows || []).map((r: any) => r.product_id).filter((id: any) => id && !keep.includes(id));
        if (stale.length) await admin.from('order_products').delete().eq('order_id', String(orderId)).in('product_id', stale);
      }
    }
    return json({ ok: true, orderId });
  } catch {
    return json({ ok: false, code: 'sync_failed' });
  }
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
  const created = await createExtensionJob(admin, user, 'lookup', {
    appId, suggestType, keyword, businessId: BUSINESS_ID,
  }, { purpose: 'lookup' });
  if ('error' in created) return created.error;
  return pendingExtensionResponse(created, 'Đang chờ PC chính chủ tra cứu đơn trên Nhanh.');
}

// Composite inspectOrder: 1 job extension (lookup + histories song song,
// 1 claim/submit) thay 2 job lookup + checkAlreadyTicked. Can extension
// >= 0.4.8; ban cu tra extension_update_required de FE quay ve luong cu.
// Kiem tra prior tick trong DB WMS truoc nhu checkAlreadyTicked.
const INSPECT_MIN_EXTENSION_VERSION = '0.4.8';
async function actionInspectOrder(admin: any, user: EdgeUser, body: any) {
  if (!canProcess(user)) return fail('forbidden', 'Bạn không có quyền bắn hàng hoàn.', 403);
  if (isBulkLostScanKind(body?.scanKind)) { const denied = bulkLostForbidden(user); if (denied) return denied; }
  const appId = Number(body?.appId);
  const suggestType = String(body?.suggestType || '');
  const keyword = String(body?.keyword || '').trim().slice(0, 100);
  const originalOrderId = Number(body?.originalOrderId);
  if (!APP_ID_TO_CHANNEL[appId]) return fail('invalid_app_id', 'appId kênh không hợp lệ.');
  if (!Object.values(SUGGEST_TYPES).includes(suggestType)) {
    return fail('invalid_suggest_type', 'Loại mã chưa được xác minh payload (chỉ mã trả / mã vận đơn gốc).');
  }
  if (!keyword) return fail('invalid_keyword', 'Thiếu mã cần tra cứu.');
  if (!Number.isInteger(originalOrderId) || originalOrderId <= 0) {
    return fail('invalid_order', 'Thiếu ID đơn gốc Nhanh.');
  }
  const device = await getActiveDevice(admin, user.id);
  if (!device) {
    return fail('extension_not_paired', 'Bạn chưa ghép PC/extension của chính mình. Ghép thiết bị trước khi bắn hoàn; WMS không mượn phiên người khác.', 409);
  }
  if (compareExtensionVersion(device.extension_version, INSPECT_MIN_EXTENSION_VERSION) < 0) {
    return fail('extension_update_required',
      `PC chính chủ đang dùng extension v${device.extension_version || 'cũ'}; inspectOrder cần v${INSPECT_MIN_EXTENSION_VERSION}. Cập nhật extension hoặc dùng luồng tra cứu cũ.`,
      409, { minExtensionVersion: INSPECT_MIN_EXTENSION_VERSION, extensionVersion: device.extension_version || null });
  }
  const checked = await findPriorTick(admin, user, { originalOrderId, appId });
  if (!checked.ok) return checked.error;
  if (checked.prior && !checked.prior.amendmentCandidate) {
    await scanHistory(admin, user, {
      scanned_code: String(body?.scannedCode || '').slice(0, 100) || null,
      normalized_code: normalizeRestrictedCode(body?.scannedCode) || null,
      scan_kind: String(body?.scanKind || '').slice(0, 50) || null,
      original_order_id: originalOrderId,
      return_id: body?.returnId ? String(body.returnId) : null,
      channel: APP_ID_TO_CHANNEL[appId],
      result: 'already_ticked_blocked',
      detail: { priorTick: checked.prior },
    });
    return alreadyTickedResponse(checked.prior, checked.records);
  }
  const created = await createExtensionJob(admin, user, 'inspect', {
    appId, suggestType, keyword, orderId: originalOrderId, businessId: BUSINESS_ID,
  }, {
    purpose: 'inspect_order',
    context: { scannedCode: body?.scannedCode || null, returnId: body?.returnId || null, amendmentParentJobId: checked.prior?.jobId || null },
  });
  if ('error' in created) {
    // Thuong do migration inspect chua chay (check constraint action).
    // Bao ro de FE quay ve lookup + checkAlreadyTicked, khong treo UI.
    return fail('inspect_unavailable',
      'Chưa tạo được job inspect trên PC chính chủ (có thể migration chưa chạy). Dùng luồng tra cứu cũ.',
      503, { fallback: 'lookup+checkAlreadyTicked' });
  }
  return pendingExtensionResponse(created, 'Đang chờ PC chính chủ tra cứu đơn + kiểm tra lịch sử hoàn trên Nhanh.');
}

// Histories tuoi (<=10s) tu job inspect/histories gan nhat cua dung nguoi
// + dung don de tick tai dung beforeRecords, bo 1 vong doc truoc tick.
// Extension kiem lai tuoi luc chay; qua han thi doc lai nhu cu.
async function freshHistoriesForTick(admin: any, user: EdgeUser, originalOrderId: number) {
  const { data } = await admin.from('nhanh_extension_jobs').select('*')
    .eq('user_id', user.id).eq('status', 'succeeded')
    .in('action', ['inspect', 'histories'])
    .order('created_at', { ascending: false }).limit(10);
  for (const job of data || []) {
    if (Number(job.payload?.orderId) !== originalOrderId) continue;
    const records = sanitizeHistoryRecordsInput(job.result?.records);
    if (!records) continue;
    // historiesAt tu extension la moc doc xong; job histories ban cu
    // khong co thi lay finished_at tru 1s cho bao thu.
    const historiesAt = Number(job.result?.historiesAt)
      || (job.finished_at ? Date.parse(job.finished_at) - 1000 : 0);
    if (historiesReusable(historiesAt)) return { records, historiesAt };
    return null; // job moi nhat cua don da qua han, job cu hon con qua hon
  }
  return null;
}

// ---------------------------------------------------------------------------
// Tick hoan: job ben vung + idempotency + doc lai lich su de xac minh
// ---------------------------------------------------------------------------


function sanitizeAmendmentPhase(value: unknown): string {
  return ['queued','remove_sent','removed','add_sent','done','unknown'].includes(String(value))
    ? String(value) : 'unknown';
}
async function updateJob(admin: any, jobId: string, patch: Record<string, unknown>) {
  const clean = { ...patch };
  if ('amendment_phase' in clean) clean.amendment_phase = sanitizeAmendmentPhase(clean.amendment_phase);
  const { error } = await admin.from('nhanh_return_tick_jobs')
    .update({ ...clean, updated_at: new Date().toISOString() })
    .eq('id', jobId);
  if (error) console.error('updateJob failed', jobId, error.message);
}

// Mot so don goc (ma goc/Shopee xac nhan hoan) tick xong Nhanh khong tao
// type 16, chi chuyen don goc type 1 sang status 72 Da hoan. Day la bang
// chung da tick, khong de unknown gia (909448669, 29/12/2026).
function originalCompletedRecord(records: any[], originalOrderId: unknown) {
  return (records || []).find((r: any) =>
    String(r?.id) === String(originalOrderId)
    && Number(r?.typeId) === 1
    && Number(r?.statusId) === 72) || null;
}

function amendmentFullReturnComplete(tickJob: any, records: any[]) {
  if (!originalCompletedRecord(records, tickJob?.original_order_id)) return false;
  if (tickJob?.job_kind !== 'amendment') return true;
  const manifest = Array.isArray(tickJob.manifest) ? tickJob.manifest : [];
  const rows = (records || []).filter((r: any) => [16,17].includes(Number(r.typeId)));
  return rows.length === 0 && manifest.length > 0 && manifest.every((l: any) =>
    Number(l.received || 0) === Number(l.quantity || 0)
    && Number(l.lost || 0) === 0 && Number(l.receipt || 0) === 0);
}
function publicJob(job: any) {
  if (!job) return null;
  return {
    id: job.id,
    status: job.status,
    originalOrderId: job.original_order_id,
    returnId: job.return_id,
    ecomOrderId: job.ecom_order_id,
    channel: job.channel,
    depotId: job.depot_id,
    carrierKey: job.carrier_key,
    handoverId: job.handover_id,
    noHandoverAck: job.no_handover_ack,
    manifest: job.manifest,
    jobKind: job.job_kind || 'normal',
    parentJobId: job.parent_job_id || null,
    baselineManifest: job.baseline_manifest || [],
    deltaManifest: job.delta_manifest || [],
    amendmentPhase: job.amendment_phase || null,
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
    manifest: Array.isArray(job.manifest) ? job.manifest : [],
    jobKind: job.job_kind || 'normal',
    amendmentCandidate: job.status === 'ticked' && Array.isArray(job.manifest) && job.manifest.some((l: any) => Number(l.received || 0) < Number(l.quantity || 0)),
    records,
  };
}

function amendmentBaselineFromJob(job: any, records: any[] | null = null) {
  if (!job || job.status !== 'ticked' || !Array.isArray(job.manifest) || !job.manifest.length) return null;
  const baseline = job.manifest;
  const priorReceived = baseline.reduce((sum: number, l: any) => sum + Number(l.received || 0), 0);
  const priorLost = baseline.reduce((sum: number, l: any) => sum + Number(l.lost || 0), 0);
  const priorReceipt = baseline.reduce((sum: number, l: any) => sum + Number(l.receipt || 0), 0);
  const rows = (records || []).filter((r: any) => [16, 17].includes(Number(r.typeId)));
  if (records !== null) {
    if (originalCompletedRecord(records, job.original_order_id)) return null;
    const returnQty = rows.filter((r: any) => Number(r.typeId) === 16)
      .reduce((sum: number, r: any) => sum + Number(r.totalQuantity || 0), 0);
    const lostQty = rows.filter((r: any) => Number(r.typeId) === 17)
      .reduce((sum: number, r: any) => sum + Number(r.totalQuantity || 0), 0);
    // Baseline WMS phai khop tong live Nhanh; lech thi khong tu tick bo sung.
    if (returnQty !== priorReceived || lostQty !== priorLost) return null;
  }
  return {
    parentJobId: job.id,
    baselineManifest: baseline,
    priorReceived,
    priorLost,
    priorReceipt,
    returnOrderId: job.nhanh_return_order_id || null,
    handoverId: job.handover_id || null,
    tickedAt: job.verified_at || job.created_at || null,
    tickedBy: job.created_by_email || null,
  };
}

async function latestAmendmentBaseline(admin: any, originalOrderId: number, records: any[] | null = null) {
  const { data: live } = await admin.from('nhanh_return_tick_jobs').select('id')
    .eq('original_order_id', originalOrderId)
    .in('status', ['queued','sending','verifying','unknown']).limit(1);
  if (live?.length) return null;
  const { data: latestTicked } = await admin.from('nhanh_return_tick_jobs').select('*')
    .eq('original_order_id', originalOrderId).eq('status', 'ticked')
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  return amendmentBaselineFromJob(latestTicked, records);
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

  if (priorJob) return { ok: true, prior: priorTickFromJob(priorJob), records: [], loaded: null as any };
  if (priorScan) {
    return { ok: true, records: [], loaded: null as any, prior: {
      source: 'wms_scan_history', jobId: priorScan.job_id, status: 'ticked',
      returnOrderId: priorScan.detail?.nhanhReturnOrderId || null,
      handoverId: priorScan.handover_id || null, tickedAt: priorScan.created_at,
      tickedBy: priorScan.actor_email || null, records: [],
    } };
  }
  return { ok: true, prior: null, records: [], loaded: null as any };
}

function alreadyTickedResponse(prior: any, records: any[] = []) {
  const live = ['queued','sending','verifying'].includes(prior?.status);
  const unknown = prior?.status === 'unknown';
  return fail(
    live ? 'tick_job_live' : unknown ? 'tick_job_unknown' : 'already_ticked_on_nhanh',
    live ? 'Đơn đang có job tick xử lý. Chờ kết quả, không tick chồng.'
      : unknown ? 'Đơn có job tick chưa rõ kết quả. Kiểm tra lịch sử Nhanh và xử lý job cũ trước.'
      : 'Đã tick hoàn trước đó. Baseline không khớp nên chưa tick bổ sung tự động.',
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
  if (checked.prior && !checked.prior.amendmentCandidate) {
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
  const created = await createExtensionJob(admin, user, 'histories', {
    orderId: originalOrderId, appId, businessId: BUSINESS_ID,
  }, { purpose: 'check_already_ticked', context: { scannedCode: body?.scannedCode || null, returnId: body?.returnId || null } });
  if ('error' in created) return created.error;
  return pendingExtensionResponse(created, 'Đang chờ PC chính chủ kiểm tra lịch sử hoàn trên Nhanh.');
}


// Tick mat hang loat: preview resolve ID don goc tren san trong WMS va
// chan som trung/khong thay/nhieu don/han che/da hoan/huy/job cu. Tick
// that van di qua actionTick + extension inspect/histories tung don.
async function actionBulkLostPreview(admin: any, user: EdgeUser, body: any) {
  if (!canProcess(user)) return fail('forbidden', 'Bạn không có quyền vào trang Xử lý đơn hoàn.', 403);
  { const denied = bulkLostForbidden(user); if (denied) return denied; }
  const input = Array.isArray(body?.ecomOrderIds) ? body.ecomOrderIds : [];
  const ids = input.map((v: any) => String(v || '').trim()).filter(Boolean).slice(0, 200);
  if (!ids.length) return fail('invalid_bulk_ids', 'Dán ít nhất một ID đơn gốc trên sàn.');
  if (input.length > 200) return fail('bulk_too_large', 'Mỗi lần tối đa 200 ID đơn sàn.');
  const uniqueIds = [...new Set(ids)];
  const [ordersRes, returnsRes, restrictedRows] = await Promise.all([
    admin.from('orders').select('id,status,sale_channel,depot_id,carrier_name,carrier_code,ecom_order_id')
      .in('ecom_order_id', uniqueIds).limit(1000),
    admin.from('ecom_return_orders').select('return_id,original_ecom_order_id,platform_name,return_tracking_number,marketplace_status,nhanh_status')
      .in('original_ecom_order_id', uniqueIds).limit(1000),
    listRestrictedOrders(admin).catch(() => null),
  ]);
  if (ordersRes.error) return fail('bulk_preview_failed', 'Không đối chiếu được đơn trong WMS. Chưa tick gì.', 503);
  if (!restrictedRows) return fail('restricted_check_failed', 'Không kiểm tra được Đơn hạn chế. Đã dừng an toàn, chưa tick.', 503);
  const orders = ordersRes.data || [];
  const orderIds = [...new Set(orders.map((o: any) => Number(o.id)).filter((id: number) => id > 0))];
  const [productsRes, jobsRes, scansRes] = orderIds.length ? await Promise.all([
    admin.from('order_products').select('order_id,product_id,product_code,product_name,quantity,price')
      .in('order_id', orderIds.map(String)).limit(5000),
    admin.from('nhanh_return_tick_jobs').select('*').in('original_order_id', orderIds)
      .order('created_at', { ascending: false }).limit(1000),
    admin.from('nhanh_return_scan_history').select('*').in('original_order_id', orderIds)
      .eq('result', 'ticked').order('created_at', { ascending: false }).limit(1000),
  ]) : [{ data: [] }, { data: [] }, { data: [] }];
  if (productsRes.error || jobsRes.error || scansRes.error) {
    return fail('bulk_preview_failed', 'Không đối chiếu đủ sản phẩm/job cũ. Đã dừng an toàn, chưa tick.', 503);
  }
  const byEcom = new Map<string, any[]>();
  for (const o of orders) {
    const key = String(o.ecom_order_id || '');
    byEcom.set(key, [...(byEcom.get(key) || []), o]);
  }
  const productsByOrder = new Map<string, any[]>();
  for (const prod of productsRes.data || []) {
    const key = String(prod.order_id);
    productsByOrder.set(key, [...(productsByOrder.get(key) || []), prod]);
  }
  const jobsByOrder = new Map<string, any[]>();
  for (const job of jobsRes.data || []) {
    const key = String(job.original_order_id);
    jobsByOrder.set(key, [...(jobsByOrder.get(key) || []), job]);
  }
  const scansByOrder = new Map<string, any[]>();
  for (const scan of scansRes.data || []) {
    const key = String(scan.original_order_id);
    scansByOrder.set(key, [...(scansByOrder.get(key) || []), scan]);
  }
  const returnsByEcom = new Map<string, any[]>();
  for (const ret of returnsRes.data || []) {
    const key = String(ret.original_ecom_order_id || '');
    returnsByEcom.set(key, [...(returnsByEcom.get(key) || []), ret]);
  }
  const carrierCodes = [...new Set(orders.map((o: any) => String(o.carrier_code || '').trim()).filter(Boolean))];
  const siblingsRes = carrierCodes.length
    ? await admin.from('orders').select('id,ecom_order_id,carrier_code').in('carrier_code', carrierCodes).limit(1000)
    : { data: [], error: null };
  if (siblingsRes.error) return fail('bulk_preview_failed', 'Không kiểm tra được đơn gộp kiện. Đã dừng an toàn, chưa tick.', 503);
  const siblingsByCarrier = new Map<string, any[]>();
  for (const sib of siblingsRes.data || []) {
    const key = String(sib.carrier_code || '');
    siblingsByCarrier.set(key, [...(siblingsByCarrier.get(key) || []), sib]);
  }
  const seen = new Set<string>();
  const rows = ids.map((ecomOrderId: string, index: number) => {
    const reasons: string[] = [];
    if (seen.has(ecomOrderId)) reasons.push('ID trùng trong danh sách dán');
    seen.add(ecomOrderId);
    const matches = byEcom.get(ecomOrderId) || [];
    if (!matches.length) reasons.push('Không thấy đơn gốc trong WMS');
    if (matches.length > 1) reasons.push(`ID khớp ${matches.length} đơn gốc trong WMS`);
    const order = matches.length === 1 ? matches[0] : null;
    const returns = returnsByEcom.get(ecomOrderId) || [];
    let channel = order ? channelFromSaleChannel(order.sale_channel) : null;
    if (!channel) {
      for (const ret of returns) {
        channel = channelFromPlatformName(ret.platform_name);
        if (channel) break;
      }
    }
    const products = order ? (productsByOrder.get(String(order.id)) || []) : [];
    const totalQuantity = products.reduce((sum: number, prod: any) => sum + Number(prod.quantity || 0), 0);
    if (order) {
      const block = returnOrderBlockReason(order.status);
      if (block?.code === 'order_cancelled') reasons.push(`Đơn đã hủy (trạng thái ${block.status})`);
      if (block?.code === 'order_already_returned') reasons.push('Đơn đã hoàn xong (72), không tick chồng');
      if (!channel) reasons.push('Không xác định được kênh Shopee/TikTok/Lazada');
      if (!Number(order.depot_id)) reasons.push('Thiếu kho AMELIE/LUNARA');
      if (!String(order.carrier_code || '').trim()) reasons.push('Thiếu mã vận đơn gốc để đối chiếu Nhanh');
      if (!products.length || totalQuantity <= 0 || products.some((prod: any) => !prod.product_id || Number(prod.quantity) <= 0)) {
        reasons.push('Thiếu sản phẩm/SL Xuất trong WMS');
      }
      const restricted = matchRestrictedOrder(restrictedRows.map((r: any) => ({
        ...r, original_order_id: r.originalOrderId, return_id: r.returnId,
        ecom_order_id: r.ecomOrderId, expires_at: r.expiresAt, input_code: r.inputCode,
      })), {
        scannedCode: ecomOrderId, originalOrderId: Number(order.id),
        ecomOrderId, trackingNumber: order.carrier_code,
        returnId: returns[0]?.return_id || null,
        returnTrackingNumber: returns[0]?.return_tracking_number || null,
      });
      if (restricted) reasons.push(`Đơn hạn chế: ${restricted.reason}`);
      const priorJob = (jobsByOrder.get(String(order.id)) || []).find((job: any) =>
        job.status !== 'cancelled');
      if (priorJob) {
        reasons.push(['unknown'].includes(priorJob.status)
          ? 'Có job tick chưa rõ kết quả, kiểm tra lịch sử Nhanh trước'
          : ['queued','sending','verifying'].includes(priorJob.status)
            ? 'Đang có job tick xử lý, không tick chồng'
            : ['ticked','already_ticked'].includes(priorJob.status) || priorJob.nhanh_return_order_id
              ? 'Đã có job tick hoàn trước đó, không tick chồng'
              : 'Có job tick cũ lỗi/bị chặn, xử lý ở Job tick hôm nay trước');
      }
      if ((scansByOrder.get(String(order.id)) || []).length) reasons.push('Lịch sử quét WMS đã ghi tick đơn này');
      const missingSiblings = (siblingsByCarrier.get(String(order.carrier_code || '')) || [])
        .filter((sib: any) => String(sib.id) !== String(order.id)
          && sib.ecom_order_id && !uniqueIds.includes(String(sib.ecom_order_id)));
      if (missingSiblings.length) {
        reasons.push(`Đơn gộp kiện với ${missingSiblings.map((sib: any) => sib.ecom_order_id).join(', ')} chưa có trong danh sách`);
      }
    }
    return {
      index, ecomOrderId, eligible: reasons.length === 0, reasons,
      originalOrderId: order ? Number(order.id) : null,
      channel, appId: channel ? RETURN_CHANNELS[channel].appId : null,
      depotId: order ? Number(order.depot_id) || null : null,
      carrierName: order?.carrier_name || '', carrierCode: order?.carrier_code || '',
      carrierKey: order ? carrierKeyFromName(order.carrier_name || '') : null,
      status: order?.status ?? null,
      returnId: returns[0]?.return_id ? String(returns[0].return_id) : null,
      products: products.map((prod: any) => ({
        productId: Number(prod.product_id), productCode: prod.product_code || '',
        name: prod.product_name || '', quantity: Number(prod.quantity || 0), price: Number(prod.price || 0),
      })),
      totalQuantity,
    };
  });
  return json({
    ok: true, rows,
    eligibleCount: rows.filter((r: any) => r.eligible).length,
    blockedCount: rows.filter((r: any) => !r.eligible).length,
    totalQuantity: rows.filter((r: any) => r.eligible).reduce((s: number, r: any) => s + r.totalQuantity, 0),
  });
}

// Gui 1 job da co (tick moi hoac retry). Khong tu retry khi unknown:
// ham nay chi duoc goi tu tick dau tien hoac jobRetry da qua cong xac nhan.

const AMENDMENT_MIN_EXTENSION_VERSION = '0.4.9';
async function actionTick(admin: any, user: EdgeUser, body: any) {
  if (!canProcess(user)) return fail('forbidden', 'Bạn không có quyền bắn/tick hàng hoàn.', 403);
  if (isBulkLostScanKind(body?.scanKind)) { const denied = bulkLostForbidden(user); if (denied) return denied; }
  const amendment = body?.amendment === true;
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
  const statusBlock = returnOrderBlockReason(order.status);
  if (statusBlock) {
    return fail(statusBlock.code, statusBlock.code === 'order_cancelled'
      ? `Đơn gốc ${originalOrderId} đã hủy (trạng thái ${statusBlock.status}). WMS đã chặn tick, chưa tick gì trên Nhanh.`
      : `Đơn gốc ${originalOrderId} đã hoàn xong (trạng thái ${statusBlock.status} - Đã chuyển hoàn). WMS đã chặn tick chồng, chưa tick thêm.`, 409, { orderStatus: statusBlock.status });
  }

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
  let amendmentBaseline: any = null;
  let amendmentParent: any = null;
  if (amendment) {
    const device = await getActiveDevice(admin, user.id);
    if (!device) return fail('extension_not_paired', 'Bạn chưa ghép PC/extension của chính mình.', 409);
    if (compareExtensionVersion(device.extension_version, AMENDMENT_MIN_EXTENSION_VERSION) < 0) {
      return fail('extension_update_required', `Tick bổ sung cần extension v${AMENDMENT_MIN_EXTENSION_VERSION}. Cập nhật extension rồi bắn lại.`, 409, { minExtensionVersion: AMENDMENT_MIN_EXTENSION_VERSION, extensionVersion: device.extension_version || null });
    }
    const { data: liveJobs } = await admin.from('nhanh_return_tick_jobs').select('*')
      .eq('original_order_id', originalOrderId)
      .in('status', ['queued','sending','verifying','unknown'])
      .order('created_at', { ascending: false }).limit(1);
    const live = liveJobs?.[0] || null;
    if (live) return fail('amendment_job_live', 'Đơn đang có job tick/chưa rõ kết quả. Kiểm tra lịch sử và xử lý job cũ trước khi tick bổ sung.', 409, { job: publicJob(live) });
    const { data: parentRow } = await admin.from('nhanh_return_tick_jobs').select('*')
      .eq('original_order_id', originalOrderId).eq('status', 'ticked')
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    amendmentParent = parentRow || null;
    amendmentBaseline = amendmentBaselineFromJob(amendmentParent);
    if (!amendmentBaseline) return fail('amendment_baseline_missing', 'Không có baseline tick trước đã xác minh trong WMS nên chưa tick bổ sung tự động.', 409);
    if (!body?.parentJobId || String(body.parentJobId) !== String(amendmentParent.id)) {
      return fail('amendment_baseline_changed', 'Baseline tick trước đã thay đổi. Mở lại đơn để đối chiếu.', 409);
    }
  }
  const lines: TickLine[] = [];
  const deltaLines: any[] = [];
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
    const expectedReturn = Number(raw?.expectedReturn ?? quantity);
    if (!Number.isInteger(received) || received < 0 || received > quantity) {
      return fail('invalid_received', `Dòng ${i + 1}: SL nhận thực tế không hợp lệ.`);
    }
    if (amendment && (!Number.isInteger(expectedReturn) || expectedReturn < 0 || received > expectedReturn)) {
      return fail('invalid_amendment_delta', `Dòng ${i + 1}: SL nhận thêm vượt phần còn thiếu.`);
    }
    // Cung productId tach nhieu dong lookup: tong SL khong vuot don goc.
    const summed = (qtyByProduct.get(String(productId)) || 0) + quantity;
    if (summed > Number(db.quantity || 0)) {
      return fail('invalid_line_quantity', `Dòng ${i + 1}: tổng SL sản phẩm vượt SL xuất của đơn gốc.`, 409);
    }
    qtyByProduct.set(String(productId), summed);
    const baseLine = amendment
      ? (amendmentBaseline.baselineManifest.find((l: any) => Number(l.orderProductId) === orderProductId)
        || amendmentBaseline.baselineManifest.find((l: any) => Number(l.productId) === productId))
      : null;
    if (amendment && !baseLine) return fail('amendment_baseline_line_missing', `Dòng ${i + 1}: baseline tick trước thiếu sản phẩm này.`, 409);
    const priorReceived = amendment ? Number(baseLine.received || 0) : 0;
    if (amendment && priorReceived + expectedReturn > quantity) {
      return fail('amendment_baseline_mismatch', `Dòng ${i + 1}: đã tick trước + còn thiếu vượt SL Xuất.`, 409);
    }
    const cumulativeReceived = priorReceived + received;
    const missing = amendment ? expectedReturn - received : quantity - received;
    const disposition = raw?.missingDisposition === 'receipt' ? 'receipt' : 'lost';
    const lost = disposition === 'receipt' ? 0 : missing;
    const receipt = amendment ? quantity - cumulativeReceived - lost : (disposition === 'receipt' ? missing : 0);
    if (receipt < 0) return fail('invalid_amendment_receipt', `Dòng ${i + 1}: SL khách nhận tính ra âm.`, 409);
    const lineName = String(db.product_name || raw?.name || '');
    if (amendment) deltaLines.push({
      orderProductId, productId, productCode: String(db.product_code || raw?.productCode || ''),
      name: lineName, quantity, priorReceived, received, expectedReturn,
      cumulativeReceived, missingDisposition: disposition, lost, receipt,
      price: Number(db.price || 0) > 0 ? Number(db.price) : Number(raw?.price || 0),
    });
    lines.push({
      orderProductId,
      productId,
      productCode: String(db.product_code || raw?.productCode || ''),
      name: lineName,
      quantity,
      received: cumulativeReceived,
      lost,
      receipt,
      // Gia tu DB; DB gia 0 thi dung gia lookup client gui (da doi chieu
      // productId/SL o tren). Status 2 = Dang khieu nai khi co mat hang.
      price: Number(db.price || 0) > 0 ? Number(db.price) : Number(raw?.price || 0),
      status: lost > 0 ? 2 : 0,
    });
  }

  if (amendment && deltaLines.reduce((sum, l) => sum + Number(l.received || 0), 0) <= 0) {
    return fail('amendment_delta_empty', 'Chưa bắn thêm sản phẩm nào để tick bổ sung.');
  }
  // Tu chon bien ban theo mapping kenh + kho + HVC don goc.
  const { data: mappings } = await admin
    .from('nhanh_return_handover_mappings')
    .select('*')
    .eq('status', 'active');
  const picked = selectHandover(mappings || [], { channel, depotId, carrierKey });
  const totalReceived = lines.reduce((sum, l) => sum + Number(l.received || 0), 0);
  const totalLost = lines.reduce((sum, l) => sum + Number(l.lost || 0), 0);
  // Mat toan bo: khong co hang nhan ve de vao bien ban Nhan HVC hoan.
  // Kem handoverId khien Nhanh ghi don mat (type 17) roi bao "Don hang
  // hoan 1 phan da duoc them vao bien ban khac" (904680981, 29/12).
  // Tick mat dung cach: handoverId rong, status 2 Dang khieu nai.
  const lostOnly = totalReceived === 0 && totalLost > 0;
  let handoverId: number | null = null;
  let noHandoverAck = false;
  if (amendment) {
    handoverId = null;
    noHandoverAck = true;
  } else if (lostOnly) {
    noHandoverAck = true;
  } else if (picked.status === 'matched') {
    handoverId = Number(picked.handover!.handover_id);
    if (body?.handoverId && Number(body.handoverId) !== handoverId) {
      return fail('handover_mismatch', 'Biên bản client chọn không khớp biên bản hôm nay tự chọn, đã chặn để tránh tick sai biên bản.', 409, {
        expectedHandoverId: handoverId,
      });
    }
  } else {
    // Khong co bien ban khop: van tick duoc (Vinh chot muc 14.6) nhung
    // bat buoc canh bao + xac nhan ro rang truoc.
    if (body?.noHandoverAck !== true) {
      return fail('no_handover_mapping', `Không có biên bản hôm nay khớp tổ hợp ${channelInfo.label} + kho ${depotId} + HVC ${carrierKey}. Tick sẽ không vào biên bản nào. Xác nhận vẫn tick để tiếp tục.`, 409, {
        combo: { channel, depotId, carrierKey },
      });
    }
    noHandoverAck = true;
  }

  const payloadHash = await sha256Hex(JSON.stringify(lines.map((l) => [
    l.orderProductId, l.productId, l.quantity, l.received, l.lost, l.receipt, l.price, l.status,
  ])));
  const idempotencyKey = await sha256Hex(amendment
    ? `amendment|${originalOrderId}|${amendmentParent.id}|${payloadHash}`
    : `${originalOrderId}|${handoverId ?? ''}|${payloadHash}`);

  const { data: existing } = await admin
    .from('nhanh_return_tick_jobs')
    .select('*')
    .eq('idempotency_key', idempotencyKey)
    .maybeSingle();
  if (amendment && existing?.status === 'ticked') {
    return json({ ok: true, code: 'amendment_ticked', job: publicJob(existing) });
  }
  if (amendment && existing && ['unknown','queued','sending','verifying'].includes(existing.status)) {
    return fail('amendment_job_live', 'Job tick bổ sung đang xử lý/chưa rõ kết quả. Không gửi lại.', 409, { job: publicJob(existing) });
  }
  if (!amendment && existing && (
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
  const checked = amendment ? { ok: true as const, prior: null, records: [] } : await findPriorTick(admin, user, {
    originalOrderId,
    appId: channelInfo.appId,
  });
  if (!checked.ok) return checked.error;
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
      ...(amendment ? {
        job_kind: 'amendment', parent_job_id: amendmentParent.id,
        baseline_manifest: amendmentBaseline.baselineManifest,
        delta_manifest: deltaLines, amendment_phase: 'queued',
      } : {}),
      payload_hash: payloadHash,
      scanned_code: String(body?.scannedCode || '').slice(0, 100) || null,
      scan_kind: String(body?.scanKind || '').slice(0, 50) || null,
      session_user_id: user.id,
      session_id: null,
      created_by: user.id,
      created_by_email: user.email ?? null,
    })
    .select('*')
    .single();
  if (jobError || !job) {
    // Unique index chong trung (cung don + bien ban dang song/da tick).
    return fail('duplicate_live_job', 'Đơn này đã có job tick đang xử lý hoặc đã tick vào biên bản này. Không tạo job trùng.', 409);
  }
  const freshHistories = amendment ? null : await freshHistoriesForTick(admin, user, originalOrderId).catch(() => null);
  const created = await createExtensionJob(admin, user, 'tick', {
    appId: channelInfo.appId, orderId: originalOrderId, handoverId, lines, businessId: BUSINESS_ID,
    ...(amendment ? { amendment: { allowRemovedBaseline: false, removeWhenClean: amendmentBaseline.priorReceived === 0 && amendmentBaseline.priorLost === 0, expectedBaseline: { returnQty: amendmentBaseline.priorReceived, lostQty: amendmentBaseline.priorLost }, removeLines: lines.map((l) => ({
      orderProductId: l.orderProductId, productId: l.productId, quantity: l.quantity,
      received: 0, lost: 0, receipt: l.quantity, price: l.price, status: 0,
    })) } } : {}),
    ...(freshHistories ? {
      beforeRecords: freshHistories.records,
      historiesAt: freshHistories.historiesAt,
      beforeRecordsOrderId: originalOrderId,
    } : {}),
  }, { tickJobId: job.id, purpose: 'tick' });
  if ('error' in created) {
    await updateJob(admin, job.id, { status: 'blocked', last_error_code: 'extension_not_paired' });
    return created.error;
  }
  await updateJob(admin, job.id, { status: 'sending', attempts: 1, sent_at: new Date().toISOString(), extension_device_id: created.device.id });
  return pendingExtensionResponse(created, amendment ? 'Đang chờ PC chính chủ bỏ đơn cũ rồi tick bổ sung trên Nhanh.' : 'Đang chờ PC chính chủ tick hoàn trên Nhanh bằng tài khoản của chính bạn.');
}

async function actionJobRetry(admin: any, user: EdgeUser, body: any) {
  if (!canRetryJob(user)) {
    return fail('forbidden', 'Bạn không có quyền vào trang Xử lý đơn hoàn để thử lại job tick.', 403);
  }
  const jobId = String(body?.jobId || '');
  const { data: job } = await admin
    .from('nhanh_return_tick_jobs').select('*').eq('id', jobId).maybeSingle();
  if (!job) return fail('job_not_found', 'Không tìm thấy job tick.', 404);
  if (isBulkLostScanKind(job.scan_kind)) { const denied = bulkLostForbidden(user); if (denied) return denied; }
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

  if (job.job_kind !== 'amendment') {
    const otherPrior = await findPriorTick(admin, user, {
      originalOrderId: Number(job.original_order_id), appId: Number(job.app_id), excludeJobId: job.id,
    });
    if (!otherPrior.ok) return otherPrior.error;
    if (otherPrior.prior) return alreadyTickedResponse(otherPrior.prior, otherPrior.records);
  }
  if (job.job_kind === 'amendment') {
    const device = await getActiveDevice(admin, user.id);
    if (!device) return fail('extension_not_paired', 'Bạn chưa ghép PC/extension của chính mình.', 409);
    if (compareExtensionVersion(device.extension_version, AMENDMENT_MIN_EXTENSION_VERSION) < 0) {
      return fail('extension_update_required', `Tick bổ sung cần extension v${AMENDMENT_MIN_EXTENSION_VERSION}. Cập nhật extension rồi thử lại.`, 409, { minExtensionVersion: AMENDMENT_MIN_EXTENSION_VERSION, extensionVersion: device.extension_version || null, job: publicJob(job) });
    }
  }
  await audit(admin, user, 'job_retry', { jobId: job.id, previousStatus: job.status });
  const created = await createExtensionJob(admin, user, 'histories', {
    orderId: Number(job.original_order_id), appId: Number(job.app_id), businessId: BUSINESS_ID,
  }, { tickJobId: job.id, purpose: 'retry_precheck', context: { confirmUnknownRetry: body?.confirmUnknownRetry === true } });
  if ('error' in created) return created.error;
  return pendingExtensionResponse(created, 'Đang chờ PC chính chủ kiểm tra lịch sử trước khi thử lại job.');
}

async function actionListJobs(admin: any, user: EdgeUser, body: any) {
  if (!canViewPage(user)) return fail('forbidden', 'Bạn không có quyền xem trang Bắn hàng hoàn.', 403);
  const limit = Math.min(1000, Math.max(1, Number(body?.limit || 50) || 50));
  const { dateKey, validFrom, validUntil } = vnDayWindow();
  let query = admin.from('nhanh_return_tick_jobs').select('*')
    .order('created_at', { ascending: false }).limit(limit);
  if (body?.originalOrderId) {
    query = query.eq('original_order_id', Number(body.originalOrderId));
  } else {
    // Danh sach gan day tinh theo ngay hom nay gio Viet Nam; qua ngay tu trong.
    query = query.gte('created_at', validFrom).lte('created_at', validUntil);
  }
  const { data } = await query;
  let rows = data || [];
  if (!body?.originalOrderId) {
    const { data: unresolved } = await admin.from('nhanh_return_tick_jobs').select('*')
      .in('status', ['queued','sending','verifying','unknown','failed','blocked'])
      .lt('created_at', validFrom).order('created_at', { ascending: false }).limit(50);
    const seen = new Set(rows.map((j: any) => j.id));
    rows = [...rows, ...(unresolved || []).filter((j: any) => !seen.has(j.id))];
  }
  return json({
    ok: true, dateKey, jobs: rows.map(publicJob),
    canRetry: canRetryJob(user), canRetryJob: canRetryJob(user),
  });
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
  if (action === 'devicePair') return actionDevicePair(admin, body);
  if (action === 'deviceHeartbeat') return actionDeviceHeartbeat(admin, body);
  if (action === 'deviceClaim') return actionDeviceClaim(admin, body);
  if (action === 'deviceJobResult') return actionDeviceJobResult(admin, body);
  if (action === 'deviceJobProgress') return actionDeviceJobProgress(admin, body);
  if (action === 'link') return fail('cookie_link_disabled', 'Luồng gửi cookie lên WMS đã tắt. Cập nhật extension v0.4.0 để ghép PC và tự tick trong Chrome của bạn.', 410);

  const user = await getUserFromReq(req, admin);
  if (!user) return fail('unauthorized', 'Không thể xác thực phiên đăng nhập!', 401);

  switch (action) {
    case 'status': return actionStatus(admin, user);
    case 'pair': return actionPair(admin, user);
    case 'check': return actionCheck(admin, user);
    case 'revoke': return actionRevoke(admin, user);
    case 'revokeUserSession': return actionRevokeUserSession(admin, user, body);
    case 'listHandovers': return actionListHandovers(admin, user, body);
    case 'listMappings': return actionStatus(admin, user);
    case 'saveMapping': return actionSaveMapping(admin, user, body);
    case 'deleteMapping': return actionDeleteMapping(admin, user, body);
    case 'syncOrderById': return actionSyncOrderById(admin, user, body);
    case 'lookup': return actionLookup(admin, user, body);
    case 'inspectOrder': return actionInspectOrder(admin, user, body);
    case 'checkAlreadyTicked': return actionCheckAlreadyTicked(admin, user, body);
    case 'tick': return actionTick(admin, user, body);
    case 'bulkLostPreview': return actionBulkLostPreview(admin, user, body);
    case 'listJobs': return actionListJobs(admin, user, body);
    case 'jobRetry': return actionJobRetry(admin, user, body);
    case 'extensionJobStatus': return actionExtensionJobStatus(admin, user, body);
    case 'checkRestricted': return actionCheckRestricted(admin, user, body);
    case 'saveRestricted': return actionSaveRestricted(admin, user, body);
    case 'revokeRestricted': return actionRevokeRestricted(admin, user, body);
    default: return fail('unknown_action', `Action không hợp lệ: ${action || '(trống)'}`);
  }
});
