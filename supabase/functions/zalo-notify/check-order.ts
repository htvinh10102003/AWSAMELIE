export type CheckOrderProduct = {
  product_name?: string | null;
  quantity?: number | string | null;
};

const productLine = (product: CheckOrderProduct) =>
  `${String(product.product_name || "Sản phẩm chưa có tên")} x${product.quantity ?? 0}`;

export function formatCheckOrderStock(
  orderId: string,
  products: CheckOrderProduct[] | null | undefined,
  shortNames: string[] | null,
): string {
  const orderProducts = Array.isArray(products) ? products : [];
  if (!orderProducts.length) {
    return `Đơn ${orderId}: chưa kiểm tra được tồn kho vì đơn chưa có dữ liệu sản phẩm ạ`;
  }

  const allLines = orderProducts.map(productLine);
  if (shortNames === null) {
    return `Đơn ${orderId}: chưa kiểm tra được tồn kho lúc này ạ\nSản phẩm trong đơn:\n${allLines.join("\n")}`;
  }
  if (!shortNames.length) {
    return `Đơn đã đủ hết rồi nhé ạ (${orderId}):\n${allLines.join("\n")}`;
  }

  const shortQueue = [...shortNames];
  const availableLines = orderProducts.filter((product) => {
    const shortIndex = shortQueue.indexOf(String(product.product_name || ""));
    if (shortIndex < 0) return true;
    shortQueue.splice(shortIndex, 1);
    return false;
  }).map(productLine);

  return `Đơn ${orderId} đã có:\n${availableLines.length ? availableLines.join("\n") : "Chưa có sản phẩm nào đủ hàng"}`;
}

export function checkOrderStockConclusion(
  products: CheckOrderProduct[] | null | undefined,
  shortDescriptions: string[] | null,
): string {
  if (!Array.isArray(products) || !products.length || shortDescriptions === null) {
    return "Chưa kiểm tra được tồn kho lúc này";
  }
  return shortDescriptions.length
    ? `Đang thiếu: ${shortDescriptions.join("; ")}`
    : "Đơn đã đủ hết rồi nhé ạ";
}
