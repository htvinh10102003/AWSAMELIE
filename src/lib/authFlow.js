// Pure helpers for the browser auth flows (Google OAuth callback,
// invite/recovery password links and the login screen).
//
// A valid role in app_metadata is the provisioning proof for existing
// accounts. New invites also write account_status="approved"; any other
// explicit status blocks entry. Missing/invalid role never becomes Staff.
import { ROLES, SUPER_OWNER_EMAIL } from './permissions.js';

export { SUPER_OWNER_EMAIL };
export const VALID_WMS_ROLES = ROLES;
export const DESKTOP_NEXT_PATH = '/order-report-special';
export const MOBILE_NEXT_PATH = '/mobile';
export const MIN_NEW_PASSWORD_LENGTH = 8;

export const NOT_PROVISIONED_MESSAGE =
  'Email chưa được cấp tài khoản WMS. Vui lòng liên hệ quản trị viên để được cấp quyền.';
export const EXPIRED_AUTH_LINK_MESSAGE =
  'Liên kết đã hết hạn hoặc đã được sử dụng. Vui lòng yêu cầu liên kết mới.';
export const RECOVERY_NEUTRAL_MESSAGE =
  'Nếu email này có tài khoản WMS, liên kết đặt lại mật khẩu sẽ được gửi tới hộp thư của bạn. Vui lòng kiểm tra cả mục thư rác; nếu chưa nhận được, hãy chờ vài phút rồi thử lại.';
export const PASSWORD_SET_MESSAGE =
  'Đã đặt mật khẩu thành công. Vui lòng đăng nhập lại bằng mật khẩu mới.';

const BLOCKED_NEXT_PREFIXES = ['/login', '/auth'];
const ALLOWED_AUTH_NEXT_PATHS = new Set(['/auth/nhanh/callback']);

function decodePathname(pathname) {
  let decoded = pathname;
  for (let i = 0; i < 3; i += 1) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    } catch {
      return null;
    }
  }
  return decoded;
}

function hasControlOrWhitespace(value) {
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code <= 31 || code === 127 || /\s/.test(char)) return true;
  }
  return false;
}

function pathFromLocationLike(value) {
  if (!value || typeof value !== 'object') return null;
  if (typeof value.pathname !== 'string') return null;
  const search = typeof value.search === 'string' ? value.search : '';
  const hash = typeof value.hash === 'string' ? value.hash : '';
  if (search && !search.startsWith('?')) return null;
  if (hash && !hash.startsWith('#')) return null;
  return `${value.pathname}${search}${hash}`;
}

function sanitizeNextPath(value) {
  const raw = typeof value === 'string' ? value : pathFromLocationLike(value);
  if (!raw || raw.length > 2048) return null;
  if (raw !== raw.trim() || raw.includes('\\') || hasControlOrWhitespace(raw)) return null;
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;

  const hashIndex = raw.indexOf('#');
  const beforeHash = hashIndex >= 0 ? raw.slice(0, hashIndex) : raw;
  const queryIndex = beforeHash.indexOf('?');
  const pathname = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
  if (!pathname || pathname === '/') return null;

  const decodedPathname = decodePathname(pathname);
  if (
    !decodedPathname ||
    decodedPathname.startsWith('//') ||
    decodedPathname.includes('\\') ||
    hasControlOrWhitespace(decodedPathname)
  ) {
    return null;
  }

  const normalizedPathname = decodedPathname.replace(/\/+$/, '') || '/';
  if (normalizedPathname === '/') return null;
  if (
    !ALLOWED_AUTH_NEXT_PATHS.has(normalizedPathname) &&
    BLOCKED_NEXT_PREFIXES.some(
      (prefix) => normalizedPathname === prefix || normalizedPathname.startsWith(`${prefix}/`),
    )
  ) {
    return null;
  }

  return raw;
}

/**
 * Return an internal path that is safe to navigate to after auth.
 * Absolute URLs, protocol-relative URLs, backslash tricks, encoded
 * slash tricks and auth/login loops all fall back.
 */
export function safeNextPath(value, fallback = DESKTOP_NEXT_PATH) {
  return sanitizeNextPath(value) || sanitizeNextPath(fallback) || DESKTOP_NEXT_PATH;
}

export function defaultNextPath(isMobileDevice) {
  return isMobileDevice ? MOBILE_NEXT_PATH : DESKTOP_NEXT_PATH;
}

/**
 * A user may enter WMS from the Google callback only when WMS
 * provisioning gave the account a valid role. Role/status are read
 * from app_metadata only; user_metadata is user-editable and ignored.
 */
export function isApprovedWmsUser(user) {
  if (!user || typeof user !== 'object') return false;
  const email = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
  if (email === SUPER_OWNER_EMAIL) return true;

  const appMetadata = user.app_metadata;
  if (!appMetadata || typeof appMetadata !== 'object') return false;
  return VALID_WMS_ROLES.includes(appMetadata.role) && (appMetadata.account_status === undefined || appMetadata.account_status === 'approved');
}

export function validateNewPassword(password, confirmation) {
  if (typeof password !== 'string' || password.length < MIN_NEW_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `Mật khẩu mới phải có ít nhất ${MIN_NEW_PASSWORD_LENGTH} ký tự.`,
    };
  }
  if (!password.trim()) {
    return { ok: false, error: 'Mật khẩu mới không được chỉ gồm khoảng trắng.' };
  }
  if (confirmation !== undefined && password !== confirmation) {
    return { ok: false, error: 'Mật khẩu nhập lại chưa khớp.' };
  }
  return { ok: true, error: '' };
}

function authErrorParts(error) {
  if (!error) return { code: '', text: '', status: null };
  if (typeof error === 'string') {
    return { code: error.toLowerCase(), text: error.toLowerCase(), status: null };
  }
  if (typeof error !== 'object') return { code: '', text: String(error).toLowerCase(), status: null };

  const code = String(
    error.code || error.error_code || error.error || error.details?.code || '',
  ).toLowerCase();
  const text = [
    code,
    error.name,
    error.message,
    error.error_description,
    error.description,
    error.details?.message,
  ]
    .filter((part) => typeof part === 'string')
    .join(' ')
    .toLowerCase();
  const status = typeof error.status === 'number' ? error.status : null;
  return { code, text, status };
}

export function isRateLimitAuthError(error) {
  const { code, text, status } = authErrorParts(error);
  return (
    status === 429 ||
    code.includes('rate_limit') ||
    text.includes('too many requests') ||
    text.includes('rate limit') ||
    text.includes('email rate limit exceeded')
  );
}

export function isNotProvisionedAuthError(error) {
  const { code, text } = authErrorParts(error);
  return (
    code === 'not_provisioned' ||
    code === 'signup_disabled' ||
    text.includes('signups not allowed') ||
    text.includes('signup is disabled') ||
    text.includes('signups are disabled') ||
    text.includes('email signups are disabled') ||
    text.includes('user signups are disabled')
  );
}

export function isExpiredAuthLinkError(error) {
  const { code, text } = authErrorParts(error);
  return (
    [
      'link_expired',
      'otp_expired',
      'flow_state_expired',
      'flow_state_not_found',
      'invite_not_found',
      'token_expired',
      'token_not_found',
      'invalid_token',
      'pkce_code_verifier_not_found',
      'bad_code_verifier',
      'session_not_found',
      'session_expired',
      'refresh_token_not_found',
      'refresh_token_already_used',
    ].includes(code) ||
    text.includes('link has expired') ||
    text.includes('token has expired') ||
    text.includes('otp has expired') ||
    text.includes('invalid or expired') ||
    text.includes('auth session missing') ||
    text.includes('code verifier')
  );
}

/** Stable query-string code used by AuthCallback -> /login?auth_error=... */
export function authErrorCodeForError(error) {
  const { code, text } = authErrorParts(error);
  if (isNotProvisionedAuthError(error)) return 'not_provisioned';
  if (isExpiredAuthLinkError(error)) return 'link_expired';
  if (
    code === 'provider_disabled' ||
    text.includes('provider is not enabled') ||
    text.includes('unsupported provider') ||
    text.includes('provider not supported')
  ) {
    return 'provider_disabled';
  }
  if (
    code === 'oauth_cancelled' ||
    text.includes('user denied') ||
    text.includes('user cancelled') ||
    text.includes('user canceled') ||
    (code === 'access_denied' && text.includes('denied'))
  ) {
    return 'oauth_cancelled';
  }
  return 'callback_failed';
}

/**
 * Map Supabase/URL auth errors to safe Vietnamese copy. Raw provider
 * messages are never reflected back to the user.
 *
 * Contexts: login, google, oauth_callback, recovery_request,
 * set_password, generic.
 *
 * Recovery requests are deliberately neutral for both unknown emails
 * and rate limits: the same message is shown either way, so the form
 * cannot be used to probe whether an email has a WMS account or has
 * recently requested a reset.
 */
export function mapAuthError(error, context = 'generic') {
  const { code, text } = authErrorParts(error);

  if (isNotProvisionedAuthError(error)) return NOT_PROVISIONED_MESSAGE;
  if (code === 'callback_failed') {
    return 'Không hoàn tất được đăng nhập Google. Vui lòng thử lại.';
  }
  if (code === 'oauth_cancelled' || text.includes('user denied') || text.includes('user cancelled') || text.includes('user canceled')) {
    return 'Bạn đã hủy đăng nhập Google.';
  }
  if (
    code === 'provider_disabled' ||
    text.includes('provider is not enabled') ||
    text.includes('unsupported provider') ||
    text.includes('provider not supported')
  ) {
    return 'Đăng nhập bằng Google chưa được bật. Vui lòng liên hệ quản trị viên.';
  }
  if (code === 'provider_email_needs_verification') {
    return 'Email Google chưa được xác minh nên chưa thể đăng nhập WMS.';
  }
  if (code === 'identity_already_exists' || text.includes('identity already exists')) {
    return 'Email Google này đã được liên kết với một tài khoản khác.';
  }
  if (code === 'user_banned' || text.includes('user is banned')) {
    return 'Tài khoản đang bị khóa. Vui lòng liên hệ quản trị viên.';
  }

  if (context === 'recovery_request') {
    if (isRateLimitAuthError(error) || code === 'user_not_found') {
      return RECOVERY_NEUTRAL_MESSAGE;
    }
    if (code === 'email_address_invalid' || text.includes('invalid email')) {
      return 'Email không hợp lệ. Vui lòng kiểm tra lại.';
    }
  }

  if (isRateLimitAuthError(error)) {
    return 'Bạn thao tác quá nhanh. Vui lòng chờ vài phút rồi thử lại.';
  }
  if (isExpiredAuthLinkError(error)) return EXPIRED_AUTH_LINK_MESSAGE;
  if (
    code === 'weak_password' ||
    text.includes('password should be at least') ||
    text.includes('password is too short') ||
    text.includes('weak password')
  ) {
    return `Mật khẩu chưa đủ mạnh. Vui lòng dùng ít nhất ${MIN_NEW_PASSWORD_LENGTH} ký tự.`;
  }
  if (code === 'same_password' || text.includes('same as the old password')) {
    return 'Mật khẩu mới phải khác mật khẩu hiện tại.';
  }
  if (code === 'reauthentication_needed' || code === 'reauthentication_not_valid') {
    return 'Phiên xác thực đã quá cũ. Vui lòng yêu cầu liên kết mới rồi thử lại.';
  }
  if (
    code === 'invalid_credentials' ||
    text.includes('invalid login credentials') ||
    (context === 'login' && code === 'user_not_found')
  ) {
    return 'Sai email hoặc mật khẩu.';
  }
  if (code === 'email_not_confirmed' || text.includes('email not confirmed')) {
    return 'Email chưa được xác nhận. Vui lòng kiểm tra hộp thư hoặc liên hệ quản trị viên.';
  }
  if (
    text.includes('failed to fetch') ||
    text.includes('networkerror') ||
    text.includes('network request failed') ||
    text.includes('load failed') ||
    text.includes('timeout') ||
    text.includes('hết thời gian chờ')
  ) {
    return 'Không kết nối được tới máy chủ. Vui lòng kiểm tra mạng rồi thử lại.';
  }

  if (context === 'oauth_callback') return 'Không hoàn tất được đăng nhập Google. Vui lòng thử lại.';
  if (context === 'google') return 'Không bắt đầu được đăng nhập Google. Vui lòng thử lại.';
  if (context === 'recovery_request') {
    return 'Chưa gửi được yêu cầu đặt lại mật khẩu. Vui lòng thử lại sau ít phút.';
  }
  if (context === 'set_password') return 'Chưa đặt được mật khẩu. Vui lòng thử lại.';
  if (context === 'login') return 'Đăng nhập không thành công. Vui lòng thử lại.';
  return 'Đã xảy ra lỗi xác thực. Vui lòng thử lại.';
}
