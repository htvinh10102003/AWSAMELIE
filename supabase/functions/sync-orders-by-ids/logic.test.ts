import assert from "node:assert/strict";
import test from "node:test";
import {
  dedupeProductRows,
  mapWithConcurrency,
  nhanhOrderListByIdBody,
  normalizeRequestedIds,
  parseNhanhOrderId,
  planProductReplacement,
  processSyncOrders,
  selectExactNhanhOrder,
  verifyWrittenOrder,
} from "./logic.ts";

test("nhanhOrderListByIdBody dùng filters.ids dạng mảng, không dùng filters.id", () => {
  assert.deepEqual(nhanhOrderListByIdBody(909549768), {
    filters: { ids: [909549768] },
    paginator: { size: 1 },
  });
});

// --- ID parsing / normalisation -------------------------------------------

test("parseNhanhOrderId accepts safe numeric ids and canonicalises aliases", () => {
  assert.deepEqual(parseNhanhOrderId("00123"), {
    ok: true,
    raw: "00123",
    canonicalId: "123",
    numericId: 123,
  });
  assert.equal(parseNhanhOrderId(123).ok, true);
  assert.equal(parseNhanhOrderId(" 456 ").ok, true);
});

test("parseNhanhOrderId rejects non-numeric, fractional, zero and unsafe ids", () => {
  for (const bad of ["abc", "12.3", "12a", "", "0", "-5", "+5", 0, -1, 1.5, NaN, null, {}, []]) {
    assert.equal(parseNhanhOrderId(bad).ok, false, String(bad));
  }
  // Beyond Number.MAX_SAFE_INTEGER the numeric filter could silently
  // point at a different order, so it must be refused, not rounded.
  assert.equal(parseNhanhOrderId("9007199254740993").ok, false);
});

test("normalizeRequestedIds merges aliases, drops empties, keeps invalid entries", () => {
  const entries = normalizeRequestedIds(["00123", 123, "123", "", null, "abc", "abc", "456"]);
  assert.equal(entries.length, 3);
  assert.equal(entries[0].canonicalId, "123");
  assert.equal(entries[0].numericId, 123);
  assert.deepEqual(entries[0].aliases, ["00123", "123"]);
  assert.equal(entries[1].canonicalId, null);
  assert.match(entries[1].invalidMessage, /không hợp lệ/);
  assert.equal(entries[2].canonicalId, "456");
});

// --- Exact-match selection -------------------------------------------------

test("selectExactNhanhOrder: empty is not_found, exact match wins among others", () => {
  assert.equal(selectExactNhanhOrder([], "123").kind, "not_found");
  const picked = selectExactNhanhOrder(
    [{ info: { id: 999 } }, { info: { id: "0123" } }],
    "123",
  );
  assert.equal(picked.kind, "ok");
});

test("selectExactNhanhOrder: a different order is a mismatch, never a write", () => {
  const selection = selectExactNhanhOrder([{ info: { id: 999 } }], "123");
  assert.equal(selection.kind, "mismatch");
  if (selection.kind === "mismatch") {
    assert.deepEqual(selection.returnedIds, ["999"]);
    assert.match(selection.message, /không ghi/);
  }
});

test("selectExactNhanhOrder: duplicate exact matches and malformed data are refused", () => {
  assert.equal(
    selectExactNhanhOrder([{ info: { id: 123 } }, { info: { id: 123 } }], "123").kind,
    "mismatch",
  );
  assert.equal(selectExactNhanhOrder(null, "123").kind, "malformed");
  assert.equal(selectExactNhanhOrder([{ info: {} }], "123").kind, "mismatch");
});

// --- Products --------------------------------------------------------------

test("dedupeProductRows merges (order_id, product_id) and keeps NULL-id rows separate", () => {
  const rows = dedupeProductRows([
    { order_id: "1", product_id: "10", quantity: 1, product_code: "A" },
    { order_id: "1", product_id: 10, quantity: 2, product_code: "A2" },
    { order_id: "1", product_id: null, quantity: 1 },
    { order_id: "1", product_id: "", quantity: 3 },
    { order_id: "2", product_id: "10", quantity: 5 },
  ]);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].quantity, 3);
  assert.equal(rows[0].product_code, "A");
  assert.equal(rows[1].product_id, null);
  assert.equal(rows[2].product_id, null);
});

test("planProductReplacement upserts new, deletes stale, swaps NULL rows", () => {
  const plan = planProductReplacement(["10", "11", null], [
    { order_id: "1", product_id: "10", quantity: 1 },
    { order_id: "1", product_id: "12", quantity: 1 },
    { order_id: "1", product_id: null, quantity: 1 },
  ]);
  assert.deepEqual(plan.upsertRows.map((r: any) => r.product_id), ["10", "12"]);
  assert.deepEqual(plan.staleProductIds, ["11"]);
  assert.equal(plan.insertNullRows.length, 1);
  assert.equal(plan.deleteExistingNulls, true);
});

// --- Verify after write ----------------------------------------------------

test("verifyWrittenOrder compares id, status (number/string) and updated_at", () => {
  const payload = { id: "123", status: 56, updated_at: "2026-12-22T04:00:00.000Z" };
  assert.equal(
    verifyWrittenOrder(payload, { id: 123, status: "56", updated_at: "2026-12-22T04:00:00+00:00" }).ok,
    true,
  );
  assert.equal(verifyWrittenOrder(payload, null).ok, false);
  assert.equal(verifyWrittenOrder(payload, { id: 124, status: 56 }).ok, false);
  assert.equal(
    verifyWrittenOrder(payload, { id: 123, status: 71, updated_at: payload.updated_at }).ok,
    false,
  );
  assert.equal(
    verifyWrittenOrder(payload, { id: 123, status: 56, updated_at: "2026-12-22T04:05:00.000Z" }).ok,
    false,
  );
});

// --- Orchestration with fake deps ------------------------------------------

function nhanhOrder(id: number, status = 56, products: any[] = []) {
  return { info: { id, status, updatedAt: 1766376000 }, products };
}

function makeDeps(overrides: any = {}) {
  const store = new Map<string, any>();
  const calls = {
    fetchedNumericIds: [] as number[],
    writtenIds: [] as string[],
    productOrderIds: [] as string[],
  };
  const dataByCanonical: Record<string, any> = overrides.dataByCanonical || {};
  const deps = {
    fetchOrderData: async (entry: any) => {
      calls.fetchedNumericIds.push(entry.numericId);
      const data = dataByCanonical[entry.canonicalId];
      if (data instanceof Error) throw data;
      return data ?? [];
    },
    buildPayload: (order: any) => ({
      orderId: String(order.info.id),
      payload: {
        id: String(order.info.id),
        status: order.info.status,
        updated_at: "2026-12-22T04:00:00.000Z",
      },
      products: (order.products || []).map((p: any) => ({
        order_id: String(order.info.id),
        product_id: p.id == null ? null : String(p.id),
        quantity: p.quantity ?? 1,
      })),
      productsKnown: overrides.productsKnown !== false,
    }),
    writeOrder: async (built: any) => {
      calls.writtenIds.push(built.orderId);
      if (overrides.writeFailsFor?.has(built.orderId)) {
        throw new Error("duplicate key value violates unique constraint");
      }
      store.set(built.orderId, {
        id: built.orderId,
        status: overrides.storedStatus?.[built.orderId] ?? built.payload.status,
        updated_at: built.payload.updated_at,
      });
    },
    readWrittenOrders: async (ids: string[]) => {
      if (overrides.batchReadFails) throw new Error("batch read down");
      return ids.map((id) => store.get(id)).filter(Boolean);
    },
    readWrittenOrder: async (id: string) => {
      if (overrides.singleReadFailsFor?.has(id)) throw new Error("single read down");
      return store.get(id) ?? null;
    },
    replaceProducts: async (orderId: string) => {
      calls.productOrderIds.push(orderId);
      if (overrides.productFailsFor?.has(orderId)) throw new Error("products table down");
    },
  };
  return { deps, calls, store };
}

test("regression: two ids, Nhanh returns the same other order for both — nothing wrong is written", async () => {
  // The original bug: string filter ignored, data[0] taken blindly,
  // duplicate payload ids in one upsert killed the whole batch.
  const { deps, calls } = makeDeps({
    dataByCanonical: {
      "111": [nhanhOrder(999)],
      "222": [nhanhOrder(999)],
    },
  });
  const summary = await processSyncOrders(normalizeRequestedIds(["111", "222"]), deps);
  assert.equal(summary.total, 2);
  assert.equal(summary.updated, 0);
  assert.deepEqual(calls.writtenIds, []);
  assert.equal(summary.errors.length, 2);
  assert.ok(summary.results.every((r) => r.status === "mismatch"));
});

test("mismatch for one order does not block the other; numeric filter id is used", async () => {
  const { deps, calls } = makeDeps({
    dataByCanonical: {
      "111": [nhanhOrder(999)],
      "222": [nhanhOrder(222, 40)],
    },
  });
  const summary = await processSyncOrders(normalizeRequestedIds(["111", "222"]), deps);
  assert.deepEqual(calls.fetchedNumericIds.sort(), [111, 222]);
  assert.deepEqual(calls.writtenIds, ["222"]);
  assert.equal(summary.updated, 1);
  assert.equal(summary.noLonger7174, 1);
  assert.equal(summary.errors.length, 1);
  assert.equal(summary.errors[0].orderId, "111");
});

test("invalid id fails per-order and is never fetched", async () => {
  const { deps, calls } = makeDeps({
    dataByCanonical: { "222": [nhanhOrder(222)] },
  });
  const summary = await processSyncOrders(normalizeRequestedIds(["abc", "222"]), deps);
  assert.deepEqual(calls.fetchedNumericIds, [222]);
  assert.equal(summary.updated, 1);
  assert.equal(summary.results[0].status, "invalid");
  assert.equal(summary.errors.length, 1);
});

test("aliases of one canonical id fetch and write once, mapping is reported", async () => {
  const { deps, calls } = makeDeps({
    dataByCanonical: { "123": [nhanhOrder(123, 71)] },
  });
  const summary = await processSyncOrders(normalizeRequestedIds(["00123", "123", 123]), deps);
  assert.equal(summary.total, 1);
  assert.equal(summary.updated, 1);
  assert.equal(summary.noLonger7174, 0);
  assert.deepEqual(calls.writtenIds, ["123"]);
  assert.deepEqual(summary.aliases, [
    { requestedId: "00123", canonicalId: "123", aliases: ["00123", "123"] },
  ]);
});

test("duplicate canonical entries write once and mirror the owner result", async () => {
  const { deps, calls } = makeDeps({
    dataByCanonical: { "123": [nhanhOrder(123)] },
  });
  const entries = normalizeRequestedIds(["123"]);
  const duplicate = { ...entries[0], index: 1, requestedId: "0123", aliases: ["0123"] };
  const summary = await processSyncOrders([entries[0], duplicate], deps);
  assert.deepEqual(calls.writtenIds, ["123"]);
  assert.equal(summary.updated, 2);
  assert.match(summary.results[1].message, /chỉ ghi một lần/);
});

test("fetch failure and not_found are isolated per order", async () => {
  const { deps } = makeDeps({
    dataByCanonical: {
      "111": new Error("Nhanh.vn báo lỗi: token hết hạn"),
      "222": [],
      "333": [nhanhOrder(333)],
    },
  });
  const summary = await processSyncOrders(normalizeRequestedIds(["111", "222", "333"]), deps);
  assert.equal(summary.updated, 1);
  assert.deepEqual(summary.notFound, ["222"]);
  assert.equal(summary.errors.length, 1);
  assert.equal(summary.errors[0].orderId, "111");
});

test("write failure for one order does not block the others", async () => {
  const { deps, calls } = makeDeps({
    dataByCanonical: { "111": [nhanhOrder(111)], "222": [nhanhOrder(222)] },
    writeFailsFor: new Set(["111"]),
  });
  const summary = await processSyncOrders(normalizeRequestedIds(["111", "222"]), deps);
  assert.equal(summary.updated, 1);
  assert.deepEqual(calls.productOrderIds, ["222"]);
  assert.match(summary.errors[0].message, /Lỗi ghi orders/);
});

test("verify mismatch is not counted as updated and products are skipped", async () => {
  const { deps, calls } = makeDeps({
    dataByCanonical: { "111": [nhanhOrder(111, 40)], "222": [nhanhOrder(222, 40)] },
    storedStatus: { "111": 71 },
  });
  const summary = await processSyncOrders(normalizeRequestedIds(["111", "222"]), deps);
  assert.equal(summary.updated, 1);
  assert.equal(summary.noLonger7174, 1);
  assert.deepEqual(calls.productOrderIds, ["222"]);
  assert.match(summary.errors[0].message, /không khớp payload/);
});

test("batch verify read failure falls back to per-order reads", async () => {
  const { deps } = makeDeps({
    dataByCanonical: { "111": [nhanhOrder(111)], "222": [nhanhOrder(222)] },
    batchReadFails: true,
    singleReadFailsFor: new Set(["111"]),
  });
  const summary = await processSyncOrders(normalizeRequestedIds(["111", "222"]), deps);
  assert.equal(summary.updated, 1);
  assert.equal(summary.results[0].status, "error");
  assert.match(summary.results[0].message, /đọc lại sau ghi/);
  assert.equal(summary.results[1].status, "updated");
});

test("product failure keeps the verified update and is reported in warnings + errors", async () => {
  const { deps } = makeDeps({
    dataByCanonical: {
      "111": [nhanhOrder(111, 56, [{ id: 10 }, { id: 10 }])],
      "222": [nhanhOrder(222)],
    },
    productFailsFor: new Set(["111"]),
  });
  const summary = await processSyncOrders(normalizeRequestedIds(["111", "222"]), deps);
  assert.equal(summary.updated, 2);
  assert.equal(summary.warnings.length, 1);
  assert.equal(summary.warnings[0].orderId, "111");
  assert.equal(summary.errors.length, 1);
  assert.match(summary.errors[0].message, /đơn đã cập nhật/);
  assert.equal(summary.results[0].status, "updated");
});

test("missing products array keeps old products with a warning, no replace call", async () => {
  const { deps, calls } = makeDeps({
    dataByCanonical: { "111": [nhanhOrder(111)] },
    productsKnown: false,
  });
  const summary = await processSyncOrders(normalizeRequestedIds(["111"]), deps);
  assert.equal(summary.updated, 1);
  assert.deepEqual(calls.productOrderIds, []);
  assert.equal(summary.warnings.length, 1);
});

test("concurrency never exceeds 8 across fetch/write phases", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const track = async <T>(value: T): Promise<T> => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    inFlight -= 1;
    return value;
  };
  const ids = Array.from({ length: 40 }, (_, i) => String(1000 + i));
  const dataByCanonical: Record<string, any> = {};
  for (const id of ids) dataByCanonical[id] = [nhanhOrder(Number(id))];
  const { deps } = makeDeps({ dataByCanonical });
  const originalFetch = deps.fetchOrderData;
  const originalWrite = deps.writeOrder;
  deps.fetchOrderData = async (entry: any) => track(await originalFetch(entry));
  deps.writeOrder = async (built: any) => {
    await track(null);
    return originalWrite(built);
  };
  const summary = await processSyncOrders(normalizeRequestedIds(ids), deps);
  assert.equal(summary.updated, 40);
  assert.ok(maxInFlight <= 8, `maxInFlight=${maxInFlight}`);
  assert.ok(maxInFlight > 1, "expected parallel work");
});

test("mapWithConcurrency caps at 8 even when asked for more", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const results = await mapWithConcurrency(
    Array.from({ length: 30 }, (_, i) => i),
    100,
    async (value) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight -= 1;
      return value * 2;
    },
  );
  assert.deepEqual(results.slice(0, 3), [0, 2, 4]);
  assert.ok(maxInFlight <= 8);
});
