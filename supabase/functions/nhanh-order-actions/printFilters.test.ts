import assert from "node:assert/strict";
import test from "node:test";
import {
  isAdminSpxNoNoteCandidate,
  isBlankOrderNote,
  selectAdminSpxNoNoteOrders,
} from "./printFilters.ts";

const base = {
  id: 1,
  sale_channel: 1,
  status: 54,
  carrier_name: "SPX Express",
  description: "",
  private_description: null,
  printed_at: null,
  created_at: "2027-01-02T01:00:00Z",
};

test("blank order note ignores html and whitespace", () => {
  assert.equal(isBlankOrderNote(base), true);
  assert.equal(isBlankOrderNote({ description: "<p>&nbsp;</p>", private_description: "  " }), true);
  assert.equal(isBlankOrderNote({ description: "Gọi trước", private_description: "" }), false);
  assert.equal(isBlankOrderNote({ description: "", private_description: "HPW #123" }), false);
});

test("admin SPX no-note candidate requires every condition", () => {
  assert.equal(isAdminSpxNoNoteCandidate(base), true);
  assert.equal(isAdminSpxNoNoteCandidate({ ...base, sale_channel: 42 }), false);
  assert.equal(isAdminSpxNoNoteCandidate({ ...base, status: 56 }), false);
  assert.equal(isAdminSpxNoNoteCandidate({ ...base, carrier_name: "Giaohangnhanh" }), false);
  assert.equal(isAdminSpxNoNoteCandidate({ ...base, description: "Không gọi" }), false);
  assert.equal(isAdminSpxNoNoteCandidate({ ...base, printed_at: "2027-01-02T02:00:00Z" }), false);
});

test("select admin SPX orders dedupes, skips pending queue and sorts oldest first", () => {
  const rows = [
    { ...base, id: 3, created_at: "2027-01-02T03:00:00Z" },
    { ...base, id: 2, created_at: "2027-01-02T01:00:00Z" },
    { ...base, id: 2, created_at: "2027-01-02T01:00:00Z" },
    { ...base, id: 4, created_at: "2027-01-02T00:00:00Z" },
    { ...base, id: 5, sale_channel: 48 },
  ];
  assert.deepEqual(
    selectAdminSpxNoNoteOrders(rows, new Set(["4"])).map((o) => o.id),
    [2, 3],
  );
  assert.deepEqual(
    selectAdminSpxNoNoteOrders(rows, new Set(), 1).map((o) => o.id),
    [4],
  );
});
