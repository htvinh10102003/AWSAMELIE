// Route in dùng chung để phân biệt bill thường với bill/mã sàn có vị trí.
// Chỉ route ghi rõ "location" mới được tải sản phẩm/vị trí kệ và overlay
// khung vị trí. Route thường vẫn đi qua cảnh báo khách + ghi chú rule ở
// các hàm in tương ứng, nhưng không mở popup preview vị trí.
export const PRINT_ROUTE = Object.freeze({
  PLAIN_BILL: 'plain-bill',
  PLAIN_ECOM: 'plain-ecom',
  LOCATION_BILL: 'location-bill',
  LOCATION_ECOM: 'location-ecom',
});

export function printRouteNeedsShelfLocation(route) {
  return route === PRINT_ROUTE.LOCATION_BILL
    || route === PRINT_ROUTE.LOCATION_ECOM;
}

export async function dispatchPrintRoute(route, handlers = {}) {
  if (printRouteNeedsShelfLocation(route)) {
    return handlers.withLocation?.();
  }
  return handlers.plain?.();
}

// Bill thường A6/K80 không gửi cờ locationPreview lên Edge. Edge vẫn tự
// tải rule cảnh báo/ghi chú và overlay ghi chú mạnh nhất như trước.
export function plainBillPrintOptions(printSize) {
  return {
    printSize: String(printSize || 'A6').toUpperCase() === 'K80' ? 'K80' : 'A6',
    locationPreview: false,
  };
}
