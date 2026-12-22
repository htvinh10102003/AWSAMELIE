import assert from "node:assert/strict";
import test from "node:test";
import { redactQa, redactQaText } from "./qa-log.ts";

test("sql_used: ISO date kept, real phone and email masked", () => {
  const sql =
    "select * from orders where created_at >= '2026-12-01' and created_at < '2027-01-01' and customer_phone = '0912345678' and note ilike '%lien he khach@example.com%'";
  const out = redactQaText(sql);
  assert.match(out, /'2026-12-01'/);
  assert.match(out, /'2027-01-01'/);
  assert.match(out, /customer_phone = '\[sdt\]'/);
  assert.match(out, /\[email\]/);
  assert.doesNotMatch(out, /0912345678|khach@example\.com/);
});

test("timestamps and dd/mm/yyyy dates are not eaten by the phone regex", () => {
  // Loi cu: '2026-12-01 00:00:00' thanh '2[sdt]:00:00'.
  assert.equal(
    redactQaText("created_at >= '2026-12-01 00:00:00'"),
    "created_at >= '2026-12-01 00:00:00'",
  );
  assert.equal(
    redactQaText("created_at >= '2026-12-01T00:00:00+07:00'"),
    "created_at >= '2026-12-01T00:00:00+07:00'",
  );
  assert.equal(
    redactQaText("created_at >= '2026-12-01T17:00:00.000Z'"),
    "created_at >= '2026-12-01T17:00:00.000Z'",
  );
  assert.equal(
    redactQaText("du lieu tu 01/12/2026 den 22/12/2026"),
    "du lieu tu 01/12/2026 den 22/12/2026",
  );
  assert.equal(redactQaText("ngay 01-12-2026"), "ngay 01-12-2026");
});

test("phone formats are masked, order ids and waybills are kept", () => {
  for (const phone of [
    "0912345678",
    "0912 345 678",
    "0912.345.678",
    "0912-345-678",
    "+84912345678",
    "+84 912 345 678",
    "84912345678",
    "02438234567",
  ]) {
    assert.equal(redactQaText(`sdt ${phone} nhe`), "sdt [sdt] nhe", phone);
  }
  assert.equal(
    redactQaText("don 900000183 ma SPXVN0123456789 ngay 22/12/2026"),
    "don 900000183 ma SPXVN0123456789 ngay 22/12/2026",
  );
});

test("date next to a phone: date kept, phone masked", () => {
  assert.equal(
    redactQaText("ngay 01/12/2026 khach 0912345678 goi"),
    "ngay 01/12/2026 khach [sdt] goi",
  );
  assert.equal(
    redactQaText("'2026-12-01' and phone '0912 345 678'"),
    "'2026-12-01' and phone '[sdt]'",
  );
});

test("alias, empty input and length cap match the old redactQa", () => {
  assert.equal(redactQa, redactQaText);
  assert.equal(redactQaText(""), "");
  assert.equal(redactQaText(null), "");
  assert.equal(redactQaText(undefined), "");
  assert.equal(redactQaText("a".repeat(3000)).length, 2000);
});
