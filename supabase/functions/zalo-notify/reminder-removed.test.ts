import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Private reminders were removed 22/12/2026 (Vinh: lẫn lộn hết với các case
// khác). Routing, dispatcher and Admin/mobile UI must stay gone, while
// scheduled reports, scheduled commands and the stored reminder data stay.
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const index = read("./index.ts");
const admin = read("../../../src/pages/Admin.jsx");
const mobile = read("../../../src/pages/Mobile.jsx");

test("reminder routing and dispatcher are removed from zalo-notify", () => {
  for (const gone of [
    "dispatchReminders",
    "reminderCandidate",
    "reminderHandled",
    "parseReminderTime",
    "huynhac",
    "Người được nhắc riêng",
    "bot.reminders",
  ]) assert.equal(index.includes(gone), false, gone);
});

test("reports, scheduled commands and stored reminder data are kept", () => {
  assert.match(index, /dispatchReports\(sb\)/);
  assert.match(index, /dispatchScheduledCommands\(sb\)/);
  assert.match(index, /dispatchSendQueue\(sb\)/);
  // DB split/migrate/rollback still carry zalo_reminders so old data is kept.
  assert.match(index, /zalo_reminders/);
  assert.match(index, /reminderUsers/);
});

test("Admin and mobile no longer expose reminder UI", () => {
  for (const src of [admin, mobile]) {
    assert.equal(src.includes("Người được nhắc riêng"), false);
    assert.equal(src.includes("reminderUsers"), false);
    assert.equal(src.includes("bot.reminders"), false);
  }
  assert.match(admin, /Lịch báo cáo & Lịch lệnh/);
});
