import assert from "node:assert/strict";
import test from "node:test";
import { assertNhanhListOk, decideOrderSync } from "./logic.ts";

const base = {
  id: "1",
  updated_at: "2026-12-21T04:00:00.000Z",
  created_at: "2026-12-21T03:00:00.000Z",
  packed_at: null,
  status: 56,
  carrier_name: "SPX Express",
  carrier_code: "SPXVN1",
  order_value: 100000,
  order_total: 113000,
  cod_amount: 113000,
  customer_name: "A",
  customer_phone: "0900",
  customer_address: "Ha Noi",
  ecom_order_id: "EC1",
  depot_id: 180540,
  created_by_name: "",
  description: "",
  private_description: "",
  tracking_url: "",
  sale_channel: 42,
  traffic_source: "",
  is_declared_fee: 0,
  carrier_date: null,
  handover_ids: ["H1"],
  raw_marker: "1",
  raw_marker_webhook: null,
};

test("new order inserts", () => {
  assert.equal(decideOrderSync(null, base), "insert");
});

test("identical order is unchanged (no rewrite, no products)", () => {
  assert.equal(decideOrderSync({ ...base }, { ...base }), "unchanged");
});

test("numeric/date format differences are unchanged", () => {
  const existing = { ...base, order_value: "100000", status: "56" };
  const incoming = { ...base, updated_at: "2026-12-21T11:00:00+07:00" };
  assert.equal(decideOrderSync(existing, incoming), "unchanged");
});

test("packed transition at same updated_at is changed", () => {
  const incoming = { ...base, status: 40, packed_at: "2026-12-21T04:00:00.000Z" };
  assert.equal(decideOrderSync({ ...base }, incoming), "changed");
});

test("newer pulled updated_at is changed", () => {
  const incoming = { ...base, updated_at: "2026-12-21T04:05:00.000Z" };
  assert.equal(decideOrderSync({ ...base }, incoming), "changed");
});

test("webhook newer than pulled copy is stale and must not overwrite", () => {
  const existing = { ...base, status: 59, updated_at: "2026-12-21T04:10:00.000Z" };
  const incoming = { ...base, status: 40 };
  assert.equal(decideOrderSync(existing, incoming), "stale");
});

test("omitted optional fields do not force a rewrite", () => {
  const incoming: any = { ...base };
  delete incoming.carrier_date;
  delete incoming.handover_ids;
  const existing = { ...base, carrier_date: "2026-12-21T00:00:00.000Z" };
  assert.equal(decideOrderSync(existing, incoming), "unchanged");
});

test("missing stored raw payload is restored once", () => {
  const existing = { ...base, raw_marker: null, raw_marker_webhook: null };
  assert.equal(decideOrderSync(existing, { ...base }), "changed");
  const webhookRaw = { ...base, raw_marker: null, raw_marker_webhook: "1" };
  assert.equal(decideOrderSync(webhookRaw, { ...base }), "unchanged");
});

test("Nhanh API errors throw instead of silent success", () => {
  assert.throws(() => assertNhanhListOk(false, 500, null), /HTTP 500/);
  assert.throws(() => assertNhanhListOk(true, 200, { code: 0, message: "bad" }), /code=0/);
  assert.throws(() => assertNhanhListOk(true, 200, { code: 1, data: null }), /khong phai mang/);
  assert.doesNotThrow(() => assertNhanhListOk(true, 200, { code: 1, data: [] }));
});
