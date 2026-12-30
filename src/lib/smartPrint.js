// Co che in thong minh cho popup don: don san da co ma van don that
// uu tien ma/nhan san; don san chua co ma va don admin uu tien bill
// Nhanh A5; K80 va bill co vi tri la lua chon phu.
export function smartPrintRecommendation(order, hasRealCarrier) {
  const channel = String(order?.sale_channel || '');
  const marketplace = ['41', '42', '48'].includes(channel);
  if (marketplace && hasRealCarrier) {
    return {
      primary: 'ecom-label',
      label: 'In mã đơn sàn',
      reason: 'Đơn sàn đã có mã vận đơn thật, nhãn sàn là bản dán kiện chuẩn.',
    };
  }
  if (marketplace) {
    return {
      primary: 'nhanh-a5',
      label: 'Bill Nhanh A4/A5',
      reason: 'Đơn sàn chưa có mã vận đơn thật nên chưa lấy được mã đơn sàn; in bill Nhanh trước hoặc gửi đơn sàn để lấy mã.',
    };
  }
  return {
    primary: 'nhanh-a5',
    label: 'Bill Nhanh A4/A5',
    reason: 'Đơn Admin in bill Nhanh khổ A5; K80 dùng khi in máy nhiệt.',
  };
}
