const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';

async function readDriveError(response) {
  const text = await response.text().catch(() => '');
  try {
    const parsed = JSON.parse(text);
    return parsed?.error?.message || text;
  } catch {
    return text;
  }
}

/**
 * Mở quyền Anyone with the link -> Viewer cho một file/thư mục Drive.
 * Kiểm tra quyền hiện có trước để bấm thử lại không tạo quyền trùng.
 */
export async function shareDriveAnyoneViewer({ accessToken, fileId, fetchImpl = fetch }) {
  const id = String(fileId || '').trim();
  if (!accessToken) throw new Error('Thiếu quyền kết nối Google Drive để mở link xem.');
  if (!id) throw new Error('Thiếu mã file/thư mục Google Drive để mở link xem.');

  const permissionsUrl = `${DRIVE_API_BASE}/files/${encodeURIComponent(id)}/permissions?supportsAllDrives=true`;
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  };

  const listResponse = await fetchImpl(`${permissionsUrl}&fields=permissions(id,type,role)`, {
    method: 'GET',
    headers,
  });
  if (!listResponse.ok) {
    const detail = await readDriveError(listResponse);
    throw new Error(`Không kiểm tra được quyền link Drive (${listResponse.status})${detail ? `: ${detail}` : ''}`);
  }

  const listed = await listResponse.json().catch(() => ({}));
  const alreadyShared = (listed.permissions || []).some((permission) => (
    permission?.type === 'anyone' && ['reader', 'commenter', 'writer'].includes(permission?.role)
  ));
  if (alreadyShared) return { fileId: id, alreadyShared: true };

  const createResponse = await fetchImpl(permissionsUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      type: 'anyone',
      role: 'reader',
      allowFileDiscovery: false,
    }),
  });
  if (!createResponse.ok) {
    const detail = await readDriveError(createResponse);
    throw new Error(`Không mở được quyền ai có link cũng xem trên Drive (${createResponse.status})${detail ? `: ${detail}` : ''}`);
  }

  return { fileId: id, alreadyShared: false };
}
