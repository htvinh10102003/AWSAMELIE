const clean = (value) => String(value || '').trim();

export function driveFolderUrl(folderId) {
  const id = clean(folderId);
  return id ? `https://drive.google.com/drive/folders/${encodeURIComponent(id)}` : '';
}

export function getComplaintDriveLinks(item = {}) {
  const folderId = clean(item.drive_return_folder_id || item.returnFolderId || item.folderId);
  return [
    {
      key: 'folder',
      label: 'Thư mục mã đơn',
      copyLabel: 'Thư mục mã vận đơn trả',
      url: clean(item.drive_return_folder_url || item.folderUrl) || driveFolderUrl(folderId),
    },
    {
      key: 'packing',
      label: 'Video đóng hàng',
      copyLabel: 'Video đóng hàng',
      url: clean(item.packing_video_url || item.packingVideoUrl),
    },
    {
      key: 'return',
      label: 'Video bóc hoàn',
      copyLabel: 'Video bóc hoàn',
      url: clean(item.return_video_url || item.returnVideoUrl),
    },
  ];
}

export function buildComplaintDriveCopyText(item = {}) {
  const code = clean(item.hvc_code || item.returnCarrierCode);
  const lines = getComplaintDriveLinks(item)
    .filter((link) => link.url)
    .map((link) => `${link.copyLabel}: ${link.url}`);
  if (!lines.length) return '';
  return [code ? `Mã vận đơn trả: ${code}` : '', ...lines].filter(Boolean).join('\n');
}
