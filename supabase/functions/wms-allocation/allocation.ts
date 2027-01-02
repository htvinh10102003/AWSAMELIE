// Logic phân bổ tồn kho thuần của wms-allocation.
//
// Tách khỏi index.ts để test tương đương với logic cũ mà không cần gọi
// Supabase. Semantics phải giữ nguyên tuyệt đối:
// - Đơn được sắp theo priority rules, tie giữ thứ tự đầu vào (đơn đã được
//   kéo theo id tăng dần phía DB).
// - Khớp tồn theo product_id (trim) -> product_code chuẩn hóa ->
//   product_name chuẩn hóa. Chuẩn hóa: lowercase, bỏ khoảng trắng/-/_.
// - Inventory alias trùng: dòng inventory sau (theo thứ tự đầu vào, tức
//   product_id tăng dần phía DB) ghi đè alias trước; cùng một dòng dùng
//   chung một stock object cho mọi alias của nó.
// - Greedy từng dòng sản phẩm: đơn thiếu một phần vẫn giữ/trừ phần đã
//   phân bổ, đơn sau chỉ còn phần tồn còn lại.
// - Status 40 luôn vào printable và vẫn trừ tồn (kể cả âm).
// - Đơn không có sản phẩm vào outOfStock và tăng invalidCount.

export const cleanStr = (str: any): string => {
  if (!str) return "";
  return String(str).toLowerCase().replace(/[\s\-_]+/g, "").trim();
};

export type AllocationGroups = {
  printable: any[];
  holding: any[];
  outOfStock: any[];
  invalidCount: number;
};

export function buildInventoryMap(rawInventory: any[]): Record<string, any> {
  const inventoryMap: Record<string, any> = {};
  rawInventory.forEach((inv) => {
    const pId = String(inv.product_id).trim();
    const pCode = cleanStr(inv.product_code);
    const pName = cleanStr(inv.product_name);
    const stockItem = {
      on_hand: Number(inv.on_hand || 0),
      original: Number(inv.on_hand || 0),
    };
    if (pId && pId !== "undefined") inventoryMap[`id_${pId}`] = stockItem;
    if (pCode) inventoryMap[`code_${pCode}`] = stockItem;
    if (pName) inventoryMap[`name_${pName}`] = stockItem;
  });
  return inventoryMap;
}

export function sortOrdersByPriority(rawOrders: any[], priorityRules: string[]): any[] {
  return [...rawOrders].sort((a, b) => {
    for (const rule of priorityRules) {
      if (rule.startsWith("STATUS_")) {
        const code = Number(rule.replace("STATUS_", ""));
        const aStat = Number(a.status);
        const bStat = Number(b.status);
        if (aStat === code && bStat !== code) return -1;
        if (bStat === code && aStat !== code) return 1;
      }
      if (rule === "DATE_ASC") {
        const timeDiff = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
        if (timeDiff !== 0) return timeDiff;
      }
      if (rule === "DATE_DESC") {
        const timeDiff = new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
        if (timeDiff !== 0) return timeDiff;
      }
    }
    return 0;
  });
}

export function allocateOrders(
  rawOrders: any[],
  rawInventory: any[],
  priorityRules: string[],
): AllocationGroups {
  const inventoryMap = buildInventoryMap(rawInventory);
  const sortedOrders = sortOrdersByPriority(rawOrders, priorityRules);

  const printable: any[] = [];
  const holding: any[] = [];
  const outOfStock: any[] = [];
  let invalidCount = 0;

  sortedOrders.forEach((order) => {
    if (!order.order_products || order.order_products.length === 0) {
      invalidCount++;
      outOfStock.push(order);
      return;
    }
    // Giữ nguyên code hiện tại: status 40 được coi đủ hàng.
    const isPacked = ["40"].includes(String(order.status));
    let totalItemsNeeded = 0;
    let itemsAllocated = 0;
    const shortItems: any[] = [];

    order.order_products.forEach((prod: any) => {
      const reqQty = Number(prod.quantity);
      totalItemsNeeded += reqQty;
      const pId = String(prod.product_id).trim();
      const pCode = cleanStr(prod.product_code);
      const pName = cleanStr(prod.product_name);

      let stockData =
        inventoryMap[`id_${pId}`] ||
        inventoryMap[`code_${pCode}`] ||
        inventoryMap[`name_${pName}`];
      if (!stockData) stockData = { on_hand: 0, original: 0 };

      let allocated = 0;
      if (isPacked) {
        allocated = reqQty;
        stockData.on_hand -= reqQty;
      } else if (stockData.on_hand > 0) {
        allocated = Math.min(reqQty, stockData.on_hand);
        stockData.on_hand -= allocated;
      }
      itemsAllocated += allocated;

      if (!isPacked && allocated < reqQty) {
        shortItems.push({
          name: prod.product_name || `Mã: ${pId}`,
          req: reqQty,
          allocated,
          missing: reqQty - allocated,
          original: stockData.original,
          remaining: stockData.on_hand,
        });
      }
    });

    order.debug_shortItems = shortItems;
    if (isPacked || itemsAllocated === totalItemsNeeded) printable.push(order);
    else if (itemsAllocated > 0) holding.push(order);
    else outOfStock.push(order);
  });

  return { printable, holding, outOfStock, invalidCount };
}

// Tính thay đổi cho bảng orders_printabledate sau mỗi đợt phân bổ:
// - insertIds: đơn lần đầu vào nhóm đủ hàng (chưa có dòng ngày).
// - deleteIds: đơn đã có dòng ngày nhưng rớt khỏi nhóm đủ hàng (sang
//   Tạm giữ/Hết hàng) — xóa để lần vào lại đủ hàng ghi ngày mới.
// Đơn không còn trong đợt phân bổ này (đã in/đã xóa) không đụng tới.
export const computePrintableDateChanges = (
  printable: any[],
  holding: any[],
  outOfStock: any[],
  printableDateMap: Record<string, any>,
) => {
  const hasRow = (o: any) => Boolean(printableDateMap[String(o.id)]);
  const insertIds = printable.filter((o) => !hasRow(o)).map((o) => String(o.id));
  const deleteIds = [...holding, ...outOfStock]
    .filter((o) => hasRow(o))
    .map((o) => String(o.id));
  return { insertIds, deleteIds };
};

// Response gọn cho trang Đơn hàng đặc biệt: map order_id -> nhóm + chi
// tiết thiếu + ngày đủ hàng + vài trường tối thiểu để dựng filter options,
// lọc đơn tồn/miss mã vận đơn. Không mang raw_data/description/sản phẩm.
export function buildCompactAllocation(
  groups: AllocationGroups,
  totalOrders: number,
  totalProducts: number,
) {
  const allocation: Record<string, any> = {};
  const addGroup = (rows: any[], group: string) => {
    rows.forEach((order) => {
      allocation[String(order.id)] = {
        group,
        debug_shortItems: order.debug_shortItems || [],
        printable_date: order.printable_date || null,
        status: order.status,
        sale_channel: order.sale_channel,
        carrier_name: order.carrier_name,
        carrier_code: order.carrier_code,
        created_by_name: order.created_by_name,
        depot_id: order.depot_id,
        created_at: order.created_at,
        printed_at: order.printed_at,
        has_products: Array.isArray(order.order_products) && order.order_products.length > 0,
      };
    });
  };
  addGroup(groups.printable, "printable");
  addGroup(groups.holding, "holding");
  addGroup(groups.outOfStock, "outOfStock");
  return {
    mode: "compact",
    allocation,
    invalidCount: groups.invalidCount,
    total_orders: totalOrders,
    total_products: totalProducts,
  };
}
