import assert from "node:assert/strict";
import test from "node:test";
import { planPrintCleanup } from "./cleanup.ts";

const now = new Date("2026-12-28T19:50:00Z");
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const obj = (n: number, days: number, part = 1) => ({
  name: `print-requests/${id(n)}-${part}.pdf`,
  created_at: new Date(now.getTime() - days * 86400000).toISOString(),
  size: 100,
});

test("printed >3d xoa row + moi part, printed moi giu", () => {
  const p = planPrintCleanup([
    { id: id(1), status: "printed", created_at: "2026-12-24T00:00:00Z", expires_at: null },
    { id: id(2), status: "printed", created_at: "2026-12-27T00:00:00Z", expires_at: null },
  ], [obj(1, 4, 1), obj(1, 4, 2), obj(2, 1)], now);
  assert.deepEqual(p.deleteRows.map((r) => r.id), [id(1)]);
  assert.equal(p.files.length, 2);
});

test("pending chua het han giu tuyet doi ke ca cu", () => {
  const p = planPrintCleanup([
    { id: id(3), status: "pending", created_at: "2026-12-01T00:00:00Z", expires_at: "2027-01-01T00:00:00Z" },
  ], [obj(3, 27)], now);
  assert.equal(p.keepPending.length, 1);
  assert.equal(p.files.length, 0);
});

test("pending het han <=7d dong row, >7d xoa row", () => {
  const p = planPrintCleanup([
    { id: id(4), status: "pending", created_at: "2026-12-24T00:00:00Z", expires_at: "2026-12-27T00:00:00Z" },
    { id: id(5), status: "pending", created_at: "2026-12-20T00:00:00Z", expires_at: "2026-12-23T00:00:00Z" },
  ], [obj(4, 4), obj(5, 8)], now);
  assert.deepEqual(p.closeRows.map((r) => r.id), [id(4)]);
  assert.deepEqual(p.deleteRows.map((r) => r.id), [id(5)]);
  assert.equal(p.files.length, 2);
});

test("orphan >3d xoa, orphan moi giu", () => {
  const p = planPrintCleanup([], [obj(6, 4), obj(7, 1)], now);
  assert.equal(p.orphanFiles.length, 1);
  assert.equal(p.bytes, 100);
});
