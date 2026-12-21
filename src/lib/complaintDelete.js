// Xóa khiếu nại qua Edge Function get-upload-url: Edge xóa video/thư mục
// Drive theo ID đã lưu trước, Drive lỗi thì giữ nguyên bản ghi để thử lại.
export function complaintVideoCount(item) {
  return [item?.packing_video_url, item?.return_video_url].filter(Boolean).length;
}

export function complaintDeleteConfirmText(item) {
  const code = item?.hvc_code || item?.nhanh_id || item?.order_id || item?.id || '';
  const count = complaintVideoCount(item);
  const videoText = count
    ? `Xóa luôn ${count} video trên Google Drive${item?.drive_return_folder_id ? ' và thư mục mã vận đơn trả nếu đã rỗng' : ''}.`
    : 'Khiếu nại này không có video Drive.';
  return `Bạn có chắc chắn muốn xóa khiếu nại ${code} không? ${videoText} Thao tác này không thể hoàn tác!`;
}

async function readFunctionError(error) {
  try {
    const context = error?.context;
    if (context && typeof context.clone === 'function') {
      const body = await context.clone().json().catch(() => null);
      if (body?.error) return body.error;
    }
  } catch {
    // Dùng message gốc bên dưới.
  }
  return error?.message || 'Không xóa được khiếu nại.';
}

export async function deleteComplaintWithDriveVideos(supabase, item) {
  const { data, error } = await supabase.functions.invoke('get-upload-url', {
    body: { action: 'delete_complaint', complaintId: item?.id },
  });
  if (error || !data?.ok) throw new Error(await readFunctionError(error));
  return data;
}
