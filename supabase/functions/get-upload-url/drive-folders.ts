// Thu muc Drive cho video khieu nai:
//   <thu muc goc>/<DD.MM.YYYY>/<ma van don tra>/<video dong goi + boc hoan>
// Cung ngay dung chung mot thu muc ngay, cung ma tra dung chung mot thu muc con.

export const DRIVE_FOLDER_MIME = "application/vnd.google-apps.folder";

export class DriveApiError extends Error {
  status: number;
  reason: string;

  constructor(message: string, status = 502, reason = "") {
    super(message);
    this.name = "DriveApiError";
    this.status = status;
    this.reason = reason;
  }
}

export function normalizeReturnCarrierCode(value: unknown): string {
  const code = String(value ?? "").trim().replace(/\s+/g, "").toUpperCase();
  if (!code) {
    throw new DriveApiError("Thiếu mã vận đơn trả để tạo thư mục video khiếu nại.", 400, "missing_return_carrier_code");
  }
  if (code.length > 80 || !/^[A-Z0-9][A-Z0-9._-]*$/.test(code)) {
    throw new DriveApiError("Mã vận đơn trả không hợp lệ để tạo thư mục Drive.", 400, "invalid_return_carrier_code");
  }
  return code;
}

// Ngay Viet Nam bang so hoc UTC+7 (khong dung Intl timezone theo quy uoc WMS).
export function formatVnFolderDate(now: Date = new Date()): string {
  const vn = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  const dd = String(vn.getUTCDate()).padStart(2, "0");
  const mm = String(vn.getUTCMonth() + 1).padStart(2, "0");
  const yyyy = String(vn.getUTCFullYear());
  return `${dd}.${mm}.${yyyy}`;
}

export function escapeDriveQueryLiteral(value: string): string {
  return String(value).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function driveErrorMessage(status: number, bodyText: string): { message: string; reason: string } {
  let reason = "";
  let detail = "";
  try {
    const parsed = JSON.parse(bodyText);
    const err = parsed?.error || parsed;
    detail = String(err?.message || parsed?.error_description || "");
    reason = String(err?.errors?.[0]?.reason || err?.status || parsed?.error || "");
  } catch {
    detail = bodyText.slice(0, 300);
  }

  if (reason === "storageQuotaExceeded" || /storage quota|quota.*exceeded|insufficient.*storage/i.test(detail)) {
    return {
      reason: reason || "storageQuotaExceeded",
      message: "Google Drive đã hết dung lượng hoặc gói cloud đã hết hạn, chưa upload được video.",
    };
  }
  if (reason === "invalid_grant" || /invalid_grant|token.*expired|token.*revoked/i.test(detail)) {
    return {
      reason: reason || "invalid_grant",
      message: "Quyền kết nối Google Drive đã hết hạn hoặc bị thu hồi, cần kết nối lại tài khoản Drive.",
    };
  }
  if (status === 401 || status === 403) {
    return {
      reason,
      message: `Google Drive từ chối quyền truy cập (${status})${detail ? `: ${detail}` : ""}`,
    };
  }
  return {
    reason,
    message: `Google Drive API lỗi ${status}${detail ? `: ${detail}` : ""}`,
  };
}

async function driveRequest(fetchImpl: typeof fetch, accessToken: string, url: string, init: RequestInit = {}): Promise<any> {
  const res = await fetchImpl(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    const parsed = driveErrorMessage(res.status, text);
    throw new DriveApiError(parsed.message, res.status >= 400 && res.status < 500 ? res.status : 502, parsed.reason);
  }
  return text ? JSON.parse(text) : {};
}

function sortFolders(folders: any[]): any[] {
  return [...folders].sort((a, b) => {
    const at = Date.parse(a?.createdTime || "") || Number.MAX_SAFE_INTEGER;
    const bt = Date.parse(b?.createdTime || "") || Number.MAX_SAFE_INTEGER;
    if (at !== bt) return at - bt;
    return String(a?.id || "").localeCompare(String(b?.id || ""));
  });
}

async function listFolders(fetchImpl: typeof fetch, accessToken: string, parentId: string, name: string): Promise<any[]> {
  const q = [
    `name = '${escapeDriveQueryLiteral(name)}'`,
    `mimeType = '${DRIVE_FOLDER_MIME}'`,
    `'${escapeDriveQueryLiteral(parentId)}' in parents`,
    "trashed = false",
  ].join(" and ");
  const params = new URLSearchParams({
    q,
    fields: "files(id,name,createdTime,parents)",
    orderBy: "createdTime",
    pageSize: "100",
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
    corpora: "allDrives",
    spaces: "drive",
  });
  const data = await driveRequest(
    fetchImpl,
    accessToken,
    `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
  );
  return sortFolders(Array.isArray(data?.files) ? data.files.filter((f: any) => f?.id) : []);
}

async function createFolder(fetchImpl: typeof fetch, accessToken: string, parentId: string, name: string): Promise<any> {
  return driveRequest(
    fetchImpl,
    accessToken,
    "https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id,name,createdTime,parents",
    {
      method: "POST",
      body: JSON.stringify({ name, mimeType: DRIVE_FOLDER_MIME, parents: [parentId] }),
    },
  );
}

async function trashFolder(fetchImpl: typeof fetch, accessToken: string, folderId: string): Promise<void> {
  await driveRequest(
    fetchImpl,
    accessToken,
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}?supportsAllDrives=true&fields=id,trashed`,
    { method: "PATCH", body: JSON.stringify({ trashed: true }) },
  );
}

export async function findOrCreateDriveFolder(opts: {
  accessToken: string;
  parentId: string;
  name: string;
  fetchImpl?: typeof fetch;
}): Promise<{ folder: any; reused: boolean; duplicateCount: number; warnings: string[] }> {
  const fetchImpl = opts.fetchImpl || fetch;
  const warnings: string[] = [];
  const existing = await listFolders(fetchImpl, opts.accessToken, opts.parentId, opts.name);
  if (existing.length) {
    return { folder: existing[0], reused: true, duplicateCount: existing.length - 1, warnings };
  }

  const created = await createFolder(fetchImpl, opts.accessToken, opts.parentId, opts.name);
  if (!created?.id) throw new DriveApiError("Google Drive không trả về thư mục vừa tạo.", 502, "missing_folder_id");

  // Drive khong co rang buoc unique theo ten/parent. Neu hai nguoi upload cung
  // luc va ca hai deu tao folder, doc lai danh sach, chon folder cu nhat va dua
  // folder thua (con rong, do chinh request nay tao) vao thung rac.
  try {
    const afterCreate = await listFolders(fetchImpl, opts.accessToken, opts.parentId, opts.name);
    if (afterCreate.length) {
      const winner = afterCreate[0];
      if (winner.id !== created.id) {
        try {
          await trashFolder(fetchImpl, opts.accessToken, created.id);
        } catch {
          warnings.push(`Có thư mục trùng “${opts.name}” chưa dọn được, hệ thống vẫn dùng thư mục cũ nhất.`);
        }
        return { folder: winner, reused: true, duplicateCount: afterCreate.length - 1, warnings };
      }
      return { folder: winner, reused: false, duplicateCount: afterCreate.length - 1, warnings };
    }
  } catch {
    warnings.push(`Chưa kiểm tra lại được thư mục trùng “${opts.name}” sau khi tạo.`);
  }
  return { folder: created, reused: false, duplicateCount: 0, warnings };
}

export async function resolveComplaintDriveFolder(opts: {
  accessToken: string;
  rootFolderId: string;
  returnCarrierCode: unknown;
  now?: Date;
  fetchImpl?: typeof fetch;
}): Promise<{
  folderId: string;
  rootFolderId: string;
  dateFolderId: string;
  returnFolderId: string;
  dateFolderName: string;
  returnCarrierCode: string;
  folderPath: string;
  reusedDateFolder: boolean;
  reusedReturnFolder: boolean;
  warnings: string[];
}> {
  const rootFolderId = String(opts.rootFolderId || "").trim();
  if (!rootFolderId) throw new DriveApiError("Chưa cấu hình thư mục gốc Google Drive.", 500, "missing_root_folder");
  const returnCarrierCode = normalizeReturnCarrierCode(opts.returnCarrierCode);
  const dateFolderName = formatVnFolderDate(opts.now || new Date());

  const dateFolder = await findOrCreateDriveFolder({
    accessToken: opts.accessToken,
    parentId: rootFolderId,
    name: dateFolderName,
    fetchImpl: opts.fetchImpl,
  });
  const returnFolder = await findOrCreateDriveFolder({
    accessToken: opts.accessToken,
    parentId: dateFolder.folder.id,
    name: returnCarrierCode,
    fetchImpl: opts.fetchImpl,
  });

  return {
    folderId: returnFolder.folder.id,
    rootFolderId,
    dateFolderId: dateFolder.folder.id,
    returnFolderId: returnFolder.folder.id,
    dateFolderName,
    returnCarrierCode,
    folderPath: `${dateFolderName}/${returnCarrierCode}`,
    reusedDateFolder: dateFolder.reused,
    reusedReturnFolder: returnFolder.reused,
    warnings: [...dateFolder.warnings, ...returnFolder.warnings],
  };
}

// Xoa video khieu nai theo ID da luu trong DB. Khong tim/xoa theo ten de
// tranh xoa nham. Thu muc ngay dung chung khong bao gio bi xoa; thu muc ma
// van don tra chi xoa khi khong con file va khong con khieu nai khac dung.
export function extractDriveFileId(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!text) return "";
  if (/^[A-Za-z0-9_-]{10,}$/.test(text)) return text;
  const match = text.match(/\/file\/d\/([A-Za-z0-9_-]+)/) || text.match(/[?&]id=([A-Za-z0-9_-]+)/);
  return match?.[1] || "";
}

function cleanDriveId(value: unknown): string {
  const id = String(value ?? "").trim();
  return /^[A-Za-z0-9_-]{10,}$/.test(id) ? id : "";
}

async function deleteDriveItem(fetchImpl: typeof fetch, accessToken: string, id: string): Promise<"deleted" | "missing"> {
  try {
    await driveRequest(
      fetchImpl,
      accessToken,
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?supportsAllDrives=true`,
      { method: "DELETE" },
    );
    return "deleted";
  } catch (error) {
    if (error instanceof DriveApiError && error.status === 404) return "missing";
    throw error;
  }
}

async function listFolderChildren(fetchImpl: typeof fetch, accessToken: string, folderId: string): Promise<any[]> {
  const children: any[] = [];
  let pageToken = "";
  do {
    const params = new URLSearchParams({
      q: `'${escapeDriveQueryLiteral(folderId)}' in parents and trashed = false`,
      fields: "nextPageToken,files(id,name,mimeType)",
      pageSize: "1000",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
      corpora: "allDrives",
      spaces: "drive",
    });
    if (pageToken) params.set("pageToken", pageToken);
    const data = await driveRequest(
      fetchImpl,
      accessToken,
      `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
    );
    children.push(...(Array.isArray(data?.files) ? data.files.filter((f: any) => f?.id) : []));
    pageToken = String(data?.nextPageToken || "");
  } while (pageToken);
  return children;
}

export async function deleteComplaintDriveAssets(opts: {
  accessToken: string;
  fileIds: unknown[];
  returnFolderId?: unknown;
  dateFolderId?: unknown;
  sharedReturnFolder?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{
  deletedFileIds: string[];
  missingFileIds: string[];
  folderDeleted: boolean;
  folderKeptReason: string;
  remainingInFolder: number;
}> {
  const fetchImpl = opts.fetchImpl || fetch;
  const fileIds = [...new Set((opts.fileIds || []).map(extractDriveFileId).filter(Boolean))];
  const returnFolderId = cleanDriveId(opts.returnFolderId);
  const dateFolderId = cleanDriveId(opts.dateFolderId);
  const deletedFileIds: string[] = [];
  const missingFileIds: string[] = [];

  for (const fileId of fileIds) {
    const result = await deleteDriveItem(fetchImpl, opts.accessToken, fileId);
    if (result === "deleted") deletedFileIds.push(fileId);
    else missingFileIds.push(fileId);
  }

  if (!returnFolderId) {
    return { deletedFileIds, missingFileIds, folderDeleted: false, folderKeptReason: "missing_folder_id", remainingInFolder: 0 };
  }
  if (dateFolderId && returnFolderId === dateFolderId) {
    return { deletedFileIds, missingFileIds, folderDeleted: false, folderKeptReason: "date_folder", remainingInFolder: 0 };
  }
  if (opts.sharedReturnFolder) {
    return { deletedFileIds, missingFileIds, folderDeleted: false, folderKeptReason: "shared_folder", remainingInFolder: 0 };
  }

  let remaining: any[];
  try {
    remaining = await listFolderChildren(fetchImpl, opts.accessToken, returnFolderId);
  } catch (error) {
    if (error instanceof DriveApiError && error.status === 404) {
      return { deletedFileIds, missingFileIds, folderDeleted: true, folderKeptReason: "already_missing", remainingInFolder: 0 };
    }
    throw error;
  }
  if (remaining.length) {
    return {
      deletedFileIds,
      missingFileIds,
      folderDeleted: false,
      folderKeptReason: "folder_not_empty",
      remainingInFolder: remaining.length,
    };
  }

  await deleteDriveItem(fetchImpl, opts.accessToken, returnFolderId);
  return { deletedFileIds, missingFileIds, folderDeleted: true, folderKeptReason: "", remainingInFolder: 0 };
}
