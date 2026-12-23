import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_CASE_MEMORY,
  UNCERTAINTY_PROMPT_RULE,
  matchedCases,
  normalizeCaseMemory,
  relevantCases,
  sanitizeCaseMemory,
} from "./case-memory.ts";

const settings = { caseMemory: DEFAULT_CASE_MEMORY };
const ids = (q: string, ctx = "") => matchedCases(settings, q, ctx).map((c) => c.id);

test("19 case mac dinh deu trong gioi han Admin, khong bi cat cut khi luu", () => {
  assert.equal(DEFAULT_CASE_MEMORY.length, 19);
  assert.equal(new Set(DEFAULT_CASE_MEMORY.map((c) => c.id)).size, 19);
  for (const c of DEFAULT_CASE_MEMORY) {
    assert.ok(c.k.length <= 120, `${c.id} k=${c.k.length}`);
    assert.ok(c.q.length <= 160, `${c.id} q=${c.q.length}`);
    assert.ok(c.a.length <= 240, `${c.id} a=${c.a.length}`);
  }
  // Luu qua Admin (sanitize) giu nguyen noi dung mac dinh.
  assert.deepEqual(sanitizeCaseMemory(DEFAULT_CASE_MEMORY), DEFAULT_CASE_MEMORY);
  for (const id of ["tra-hang-hoan-tien", "khong-chac-khong-biet", "du-hang-nguoi-tao", "gay-size-da-dat", "ly-do-chua-dong"]) {
    assert.ok(DEFAULT_CASE_MEMORY.some((c) => c.id === id), id);
  }
  assert.ok(!DEFAULT_CASE_MEMORY.some((c) => c.id === "nhac-viec"));
});

test("normalize: bo nhac-viec, bo sung case thieu, giu sua tay/bat tat/case tu them", () => {
  const saved = [
    { id: "nhac-viec", k: "nhắc việc", q: "Nhắc Long", a: "Tạo nhắc việc", on: true },
    { id: "qua-han", k: "quá hạn", q: "Sửa tay", a: "Nội dung sửa tay", on: false },
    { id: "don-cu-gioi-han", k: "đơn cũ", q: "Đơn cũ", a: "AI chỉ đọc (trừ nhắc việc đúng luồng).", on: true },
    { id: "case-rieng", k: "riêng", q: "Case riêng", a: "Giữ lại", on: true },
  ];
  const out = normalizeCaseMemory(saved);
  assert.equal(out.length, 20); // 19 mac dinh + 1 tu them
  assert.ok(!out.some((c) => c.id === "nhac-viec"));
  assert.deepEqual(out.slice(0, 19).map((c) => c.id), DEFAULT_CASE_MEMORY.map((c) => c.id));
  const quaHan = out.find((c) => c.id === "qua-han")!;
  assert.equal(quaHan.a, "Nội dung sửa tay");
  assert.equal(quaHan.on, false);
  assert.equal(out.find((c) => c.id === "don-cu-gioi-han")!.a, "AI chỉ đọc.");
  assert.equal(out[out.length - 1].id, "case-rieng");
  // Danh sach rong/thieu -> du 19 case mac dinh cho Admin va runtime.
  assert.deepEqual(normalizeCaseMemory(undefined).map((c) => c.id), DEFAULT_CASE_MEMORY.map((c) => c.id));
  assert.deepEqual(normalizeCaseMemory([]).map((c) => c.id), DEFAULT_CASE_MEMORY.map((c) => c.id));
});

test("top-3: cau mau moi case vao dung case, khong bi case cu chiem cho", () => {
  assert.equal(ids("chị Thảo có bao nhiêu đơn chờ khách xác nhận mà đủ hàng rồi?")[0], "du-hang-nguoi-tao");
  assert.equal(ids("tháng 12 sản phẩm 590 hoàn bao nhiêu con")[0], "tra-hang-hoan-tien");
  assert.equal(ids("mã 590 hoàn tiền bao nhiêu, lý do trả là gì?")[0], "tra-hang-hoan-tien");
  assert.equal(ids("đơn này hoàn chưa em?")[0], "hoan");
  assert.equal(ids("gãy size hôm nay mã nào chưa đặt hàng để đặt bên xưởng?")[0], "gay-size-da-dat");
  assert.equal(ids("đơn chưa đóng vì lý do gì, bao nhiêu chưa điền lý do?")[0], "ly-do-chua-dong");
  assert.equal(ids("doanh số chị Thảo tháng này bao nhiêu?")[0], "doanh-so");
  assert.equal(ids("hôm nay đóng gói bao nhiêu đơn?")[0], "dong-goi-hom-nay");
  assert.equal(ids("so luong don da dong hom nay")[0], "dong-goi-hom-nay");
  assert.equal(ids("đơn nào quá hạn vậy em?")[0], "qua-han");
  assert.equal(ids("mã 831 còn tồn size nào?")[0], "ton-size");
  // Ngu canh cu ve doanh so khong chiem cho cau hoi hien tai ve qua han.
  const withCtx = ids("đơn nào quá hạn vậy em?", "Hỏi: doanh số hôm nay\nĐáp: doanh thu hôm qua");
  assert.equal(withCtx[0], "qua-han");
  assert.ok(withCtx.length <= 3);
});

test("khong-chac la prompt co dinh, khong chiem top-3", () => {
  assert.match(UNCERTAINTY_PROMPT_RULE, /em không chắc/);
  assert.match(UNCERTAINTY_PROMPT_RULE, /em không biết/);
  assert.ok(!ids("em không chắc kỳ nào, trạng thái nào?").includes("khong-chac-khong-biet"));
  const note = relevantCases(settings, "chị Thảo bao nhiêu đơn chờ khách xác nhận đủ hàng, doanh số và quá hạn?", "");
  assert.ok(note.length <= 700, `relevantCases=${note.length}`);
});
