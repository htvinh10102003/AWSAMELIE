import { DriveApiError, DRIVE_FOLDER_MIME } from "./drive-folders.ts";

export const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export const DRIVE_ROOT_FOLDER_NAME = "WMS Video khiếu nại";

export type DriveOAuthState = {
  state: string;
  codeVerifier: string;
  ownerId: string;
  ownerEmail: string;
  createdAt: string;
  expiresAt: string;
};

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function randomOAuthToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

export function buildDriveAuthorizationUrl(opts: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const params = new URLSearchParams({
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    response_type: "code",
    scope: DRIVE_FILE_SCOPE,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "false",
    state: opts.state,
    code_challenge: opts.codeChallenge,
    code_challenge_method: "S256",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export function parseDriveOAuthState(value: unknown, now = new Date()): DriveOAuthState {
  let parsed: any = value;
  if (typeof value === "string") {
    try { parsed = JSON.parse(value); } catch { parsed = null; }
  }
  const expiresAt = Date.parse(parsed?.expiresAt || "");
  if (
    !parsed ||
    typeof parsed.state !== "string" || parsed.state.length < 32 ||
    typeof parsed.codeVerifier !== "string" || parsed.codeVerifier.length < 43 ||
    typeof parsed.ownerId !== "string" || !parsed.ownerId ||
    !Number.isFinite(expiresAt) || expiresAt <= now.getTime()
  ) {
    throw new DriveApiError("Phiên kết nối Google Drive đã hết hạn, hãy bấm kết nối lại trong Admin.", 400, "oauth_state_expired");
  }
  return parsed as DriveOAuthState;
}

export function assertDriveFileScope(scopeValue: unknown): string[] {
  const scopes = String(scopeValue || "").split(/\s+/).filter(Boolean);
  if (!scopes.includes(DRIVE_FILE_SCOPE)) {
    throw new DriveApiError("Google chưa cấp quyền drive.file cho WMS.", 403, "missing_drive_file_scope");
  }
  const broader = scopes.filter((scope) =>
    scope === "https://www.googleapis.com/auth/drive" ||
    scope === "https://www.googleapis.com/auth/drive.readonly" ||
    scope === "https://www.googleapis.com/auth/drive.metadata"
  );
  if (broader.length) {
    throw new DriveApiError("Google trả về quyền Drive rộng hơn drive.file, WMS đã từ chối lưu token.", 403, "drive_scope_too_broad");
  }
  return scopes;
}

export async function exchangeDriveAuthorizationCode(opts: {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  codeVerifier: string;
  fetchImpl?: typeof fetch;
}): Promise<{ accessToken: string; refreshToken: string; scopes: string[] }> {
  const fetchImpl = opts.fetchImpl || fetch;
  const res = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: opts.code,
      client_id: opts.clientId,
      client_secret: opts.clientSecret,
      redirect_uri: opts.redirectUri,
      grant_type: "authorization_code",
      code_verifier: opts.codeVerifier,
    }).toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new DriveApiError("Google không đổi được mã kết nối Drive, hãy thử kết nối lại.", 502, "oauth_exchange_failed");
  }
  const scopes = assertDriveFileScope(data?.scope);
  if (!data?.access_token || !data?.refresh_token) {
    throw new DriveApiError("Google không trả refresh token mới, hãy đồng ý lại quyền Drive.", 502, "missing_refresh_token");
  }
  return {
    accessToken: String(data.access_token),
    refreshToken: String(data.refresh_token),
    scopes,
  };
}

async function driveJson(fetchImpl: typeof fetch, accessToken: string, url: string, init: RequestInit = {}): Promise<any> {
  const res = await fetchImpl(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new DriveApiError("Google Drive từ chối kiểm tra thư mục gốc.", res.status, "drive_root_check_failed");
    (error as any).driveStatus = res.status;
    throw error;
  }
  return data;
}

// drive.file chi thay file/thu muc do app tao hoac duoc chon qua app. Neu thu
// muc goc cu tao thu cong khong truy cap duoc, tao thu muc goc moi do app tao;
// chi tra folder moi sau khi Drive xac nhan, de token cu khong bi thay nua chung.
export async function verifyOrCreateDriveRoot(opts: {
  accessToken: string;
  currentRootFolderId?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ rootFolderId: string; createdRoot: boolean; rootFolderName: string }> {
  const fetchImpl = opts.fetchImpl || fetch;
  const currentRootFolderId = String(opts.currentRootFolderId || "").trim();
  if (currentRootFolderId) {
    try {
      const folder = await driveJson(
        fetchImpl,
        opts.accessToken,
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(currentRootFolderId)}?supportsAllDrives=true&fields=id,name,mimeType,trashed`,
      );
      if (folder?.id === currentRootFolderId && folder?.mimeType === DRIVE_FOLDER_MIME && !folder?.trashed) {
        return { rootFolderId: currentRootFolderId, createdRoot: false, rootFolderName: String(folder.name || "") };
      }
    } catch (error: any) {
      if (![403, 404].includes(Number(error?.driveStatus || error?.status))) throw error;
    }
  }

  const created = await driveJson(
    fetchImpl,
    opts.accessToken,
    "https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id,name,mimeType",
    {
      method: "POST",
      body: JSON.stringify({ name: DRIVE_ROOT_FOLDER_NAME, mimeType: DRIVE_FOLDER_MIME }),
    },
  );
  if (!created?.id) {
    throw new DriveApiError("Google Drive không trả thư mục gốc vừa tạo.", 502, "missing_drive_root");
  }
  return {
    rootFolderId: String(created.id),
    createdRoot: true,
    rootFolderName: String(created.name || DRIVE_ROOT_FOLDER_NAME),
  };
}
