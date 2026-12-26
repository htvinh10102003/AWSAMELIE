import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  applySetBlock,
  blockedUsersWithNames,
  canCancelQueue,
  canRetryQueue,
  clampAdminLimit,
  mergeQaRows,
  parseBlockedList,
  queueCancelPatch,
  queueRetryPatch,
  sanitizeQaRow,
  sanitizeQueueRow,
} from "./mobile-bot-admin.ts";

test("clampAdminLimit: mac dinh 50, tran 100, san 1", () => {
  assert.equal(clampAdminLimit(undefined), 50);
  assert.equal(clampAdminLimit("abc"), 50);
  assert.equal(clampAdminLimit(0), 50);
  assert.equal(clampAdminLimit(-5), 50);
  assert.equal(clampAdminLimit(1), 1);
  assert.equal(clampAdminLimit(30.9), 30);
  assert.equal(clampAdminLimit(100), 100);
  assert.equal(clampAdminLimit(500), 100);
});

test("block list: parse loi/trung, set_block them/bo khong trung", () => {
  assert.deepEqual(parseBlockedList(""), []);
  assert.deepEqual(parseBlockedList("khong phai json"), []);
  assert.deepEqual(parseBlockedList('{"a":1}'), []);
  assert.deepEqual(parseBlockedList('["u1","u1"," u2 ",""]'), ["u1", "u2"]);
  assert.deepEqual(applySetBlock(["u1"], "u2", true), ["u1", "u2"]);
  assert.deepEqual(applySetBlock(["u1"], "u1", true), ["u1"]);
  assert.deepEqual(applySetBlock(["u1", "u2"], "u1", false), ["u2"]);
  assert.deepEqual(applySetBlock(["u1"], "u9", false), ["u1"]);
  assert.deepEqual(
    blockedUsersWithNames(["u1", "u9"], { u1: "An" }),
    [{ id: "u1", name: "An" }, { id: "u9", name: "" }],
  );
});

test("queue retry/cancel: chi trang thai cho phep, khong dung sent/sending", () => {
  for (const s of ["failed", "expired", "pending"]) assert.equal(canRetryQueue(s), true, s);
  for (const s of ["sent", "sending", "", null, undefined]) assert.equal(canRetryQueue(s), false, String(s));
  for (const s of ["pending", "failed"]) assert.equal(canCancelQueue(s), true, s);
  for (const s of ["sent", "sending", "expired", ""]) assert.equal(canCancelQueue(s), false, s);
});

test("queueRetryPatch: ve pending gui ngay, gia han 72h, reset attempts/loi", () => {
  const now = new Date("2026-12-27T00:00:00.000Z");
  assert.deepEqual(queueRetryPatch(now), {
    status: "pending",
    attempts: 0,
    claimed_at: null,
    last_error: null,
    next_attempt_at: "2026-12-27T00:00:00.000Z",
    expires_at: "2026-12-30T00:00:00.000Z",
  });
});

test("queueCancelPatch: expired + ly do nguoi huy (schema khong co cancelled)", () => {
  const now = new Date("2026-12-27T00:00:00.000Z");
  const patch = queueCancelPatch("a@example.com", now);
  assert.equal(patch.status, "expired");
  assert.equal(patch.claimed_at, null);
  assert.match(String(patch.last_error), /Đã hủy thủ công bởi a@example\.com/);
});

test("sanitizeQueueRow: camelCase, cat text/loi dai, gan dbSource", () => {
  const item = sanitizeQueueRow({
    id: "q1", channel: "warehouse", dedupe_key: "k1", text: "x".repeat(1500),
    target_chat_id: null, source: "scheduled-command", status: "failed",
    attempts: 5, last_error: "e".repeat(900), next_attempt_at: "t1",
    claimed_at: null, sent_at: null, expires_at: "t2", created_at: "t0",
  }, "bot");
  assert.equal(item.id, "q1");
  assert.equal(item.dbSource, "bot");
  assert.equal(String(item.text).length, 1000);
  assert.equal(String(item.lastError).length, 500);
  assert.equal(item.attempts, 5);
  assert.equal(item.createdAt, "t0");
});

test("qa: mask SDT/email o question/reply/sql, giu ngay thang", () => {
  const item = sanitizeQaRow({
    id: 7, created_at: "2026-12-27T01:00:00Z", asker_name: "An",
    question: "don cua 0912345678 ngay 2026-12-01",
    matched_cases: "c1", reply: "lien he khach@example.com hoac 0912 345 678",
    tool_used: "sql", sql_used: "select * from orders where phone='0912345678'",
    sheet_synced_at: null,
  }, "main");
  assert.doesNotMatch(JSON.stringify(item), /0912345678|0912 345 678|khach@example\.com/);
  assert.match(String(item.question), /\[sdt\].*2026-12-01/);
  assert.match(String(item.reply), /\[email\]/);
  assert.equal(item.dbSource, "main");
});

test("mergeQaRows: khu trung ban sao DB-BOT/main, moi nhat truoc, cat limit", () => {
  const row = (id: number, created: string, q: string) => ({
    id, created_at: created, asker_name: "An", question: q,
    matched_cases: "", reply: "r", sheet_synced_at: null,
  });
  const items = mergeQaRows([
    { row: row(1, "2026-12-27T02:00:00Z", "q2"), dbSource: "bot" },
    { row: row(9, "2026-12-27T02:00:00Z", "q2"), dbSource: "main" }, // ban sao
    { row: row(2, "2026-12-27T03:00:00Z", "q3"), dbSource: "main" },
    { row: row(3, "2026-12-27T01:00:00Z", "q1"), dbSource: "bot" },
  ], 2);
  assert.equal(items.length, 2);
  assert.deepEqual(items.map((i) => i.question), ["q3", "q2"]);
  assert.equal(items[1].dbSource, "bot"); // uu tien ban den truoc
});

// Contract gate trong index.ts: action moi dung dung quyen, action cu giu
// nguyen. (Khong chay duoc index.ts trong node vi import Deno/https.)
const index = readFileSync(new URL("./index.ts", import.meta.url), "utf8");

test("index: gate tung action moi dung spec", () => {
  assert.match(index, /action === "set_block"\) \{ const g = needPerm\("bot\.permissions"\)/);
  assert.match(index, /action === "queue_list"\) \{ const g = needPerm\("bot\.connect"\)/);
  assert.match(index, /action === "queue_retry" \|\| action === "queue_cancel"\) \{ const g = needPerm\("bot\.connect"\)/);
  assert.match(index, /action === "qa_log_list"\) \{\s*\n\s*if \(!\(isOwnerReq \|\| hasPerm\("admin\.zalo_bot"\) \|\| hasPerm\("bot\.ai_config"\)\)\)/);
  // status bo sung blockedUsers, khong bo field cu nao trong cum nay.
  assert.match(index, /blockedUsers: blockedUsersWithNames\(parseBlockedList\(await getSecret\(sb,"zalo_blocked"\)\), users\)/);
  assert.match(index, /queuePending:/);
  assert.match(index, /queueFailed:/);
});

test("index: queue dung routing dispatcher, update co dieu kien trang thai", () => {
  assert.match(index, /function queueClients\(sb:any\)/);
  assert.match(index, /sb\.__active\?\.has\("queue"\)/);
  assert.match(index, /\.update\(patch\)\.eq\("id", id\)\.in\("status", allowedFrom\)/);
  // Action cu van con.
  for (const old of ["status", "save_bot_settings", "reports_get", "scheduled_commands_list", "send_report", "muse_queue_list"]) {
    assert.match(index, new RegExp(`action === "${old}"`), old);
  }
});
