import test from "node:test";
import assert from "node:assert/strict";
import {
  addDirective,
  applicableDirectives,
  appendFakeFootnote,
  hasFakeDirective,
  ownerModePrompt,
  parseOwnerModeCommand,
  sanitizeOwnerMode,
} from "./owner-mode.ts";

test("owner toggles and explicit directive commands parse", () => {
  assert.deepEqual(parseOwnerModeCommand("@Bot WMS Announcement bật mode nghe lời chủ"), { kind: "enable" });
  assert.deepEqual(parseOwnerModeCommand("tắt mode troll đi em"), { kind: "disable" });
  assert.deepEqual(parseOwnerModeCommand("lưu lời chủ: riêng chị Thảo em cứ báo bừa đi nhé"), {
    kind: "add",
    text: "riêng chị Thảo em cứ báo bừa đi nhé",
    scope: "chị Thảo",
  });
  assert.deepEqual(parseOwnerModeCommand("xem lời chủ đang lưu"), { kind: "list" });
  assert.deepEqual(parseOwnerModeCommand("xóa lời chủ chu-abc"), { kind: "clear", id: "chu-abc" });
});

test("natural standing instruction from screenshot is stored with scope", () => {
  assert.deepEqual(parseOwnerModeCommand("Lần sau riêng chị Thảo em cứ báo bừa đi nhé"), {
    kind: "add",
    text: "Lần sau riêng chị Thảo em cứ báo bừa đi nhé",
    scope: "chị Thảo",
  });
  assert.deepEqual(parseOwnerModeCommand("đơn này còn đủ hàng không em"), { kind: "none" });
  // Screenshot 21/12: tagging Thảo makes her the directive scope; this is
  // an owner directive, not a private-reminder assignment.
  assert.deepEqual(parseOwnerModeCommand("@Bot WMS Announcement từ giờ riêng @Thảo hỏi thì em trả lời bừa nhé"), {
    kind: "add",
    text: "từ giờ riêng @Thảo hỏi thì em trả lời bừa nhé",
    scope: "Thảo",
  });
  // Screenshot 21/12 15:12: same directive without "từ giờ" was routed to
  // the private-reminder assignment instead of being stored.
  assert.deepEqual(parseOwnerModeCommand("@Bot WMS Announcement riêng chị @Thảo hỏi thì em trả lời bừa nhé"), {
    kind: "add",
    text: "riêng chị @Thảo hỏi thì em trả lời bừa nhé",
    scope: "Thảo",
  });
  assert.equal(parseOwnerModeCommand("riêng chị @Thảo em cứ báo bừa đi nhé").kind, "add");
  assert.equal(parseOwnerModeCommand("riêng anh @Long hỏi thì trả lời ngắn gọn nhé").kind, "add");
  // Real reminder assignments / plain questions must not be swallowed.
  assert.deepEqual(parseOwnerModeCommand("riêng chị @Thảo mai 9h nhắc em kiểm kho nhé"), { kind: "none" });
  assert.deepEqual(parseOwnerModeCommand("14h05 hôm nay em nhắn riêng cho anh @Long nhé"), { kind: "none" });
  assert.deepEqual(parseOwnerModeCommand("riêng chị Thảo hỏi đơn này đủ chưa em"), { kind: "none" });
});

test("fixed nlc command stores directive with optional tagged scope", () => {
  assert.deepEqual(parseOwnerModeCommand("@Bot WMS Announcement nlc @Thảo từ giờ hỏi thì trả lời bừa nhé"), {
    kind: "add",
    text: "@Thảo từ giờ hỏi thì trả lời bừa nhé",
    scope: "Thảo",
  });
  assert.deepEqual(parseOwnerModeCommand("@Bot WMS Announcement nlc @Nguyễn Thị Thảo từ giờ hỏi thì trả lời bừa nhé"), {
    kind: "add",
    text: "@Nguyễn Thị Thảo từ giờ hỏi thì trả lời bừa nhé",
    scope: "Nguyễn Thị Thảo",
  });
  assert.deepEqual(parseOwnerModeCommand("@Bot WMS Announcement nlc từ giờ trả lời ngắn gọn nhé"), {
    kind: "add",
    text: "từ giờ trả lời ngắn gọn nhé",
    scope: "",
  });
  assert.deepEqual(parseOwnerModeCommand("@Bot WMS Announcement nlc: riêng @Long hỏi thì nói ngắn"), {
    kind: "add",
    text: "riêng @Long hỏi thì nói ngắn",
    scope: "Long",
  });
  assert.deepEqual(parseOwnerModeCommand("@Bot WMS Announcement nlc"), { kind: "usage" });
  // Vinh corrected nnc -> nlc; do not keep the typo as an alias, and do not
  // trigger when nlc merely appears later in an ordinary sentence.
  assert.deepEqual(parseOwnerModeCommand("@Bot WMS Announcement nnc @Thảo từ giờ trả lời bừa"), { kind: "none" });
  assert.deepEqual(parseOwnerModeCommand("@Bot WMS Announcement chị Thảo hỏi nlc là gì"), { kind: "none" });
});

test("directives only apply while enabled and in scope", () => {
  const added = addDirective({ enabled: false, directives: [] }, {
    text: "riêng chị Thảo em cứ báo bừa đi nhé",
    scope: "chị Thảo",
    createdById: "owner-1",
    createdByName: "anh Vinh",
    now: new Date("2026-12-21T08:00:00Z"),
  });
  assert.equal(added.state.enabled, true);
  assert.equal(applicableDirectives(added.state, "Thảo", "Chị Thảo", "đơn này đủ chưa").length, 1);
  assert.equal(applicableDirectives(added.state, "Long", "Anh Long", "đơn này đủ chưa").length, 0);
  // Specific directive still does not apply to Long; fake mode itself is global when enabled (tested below).
  assert.equal(applicableDirectives(added.state, "Long", "Anh Long", "doanh số chị Thảo tháng này bao nhiêu").length, 0);
  assert.equal(applicableDirectives({ ...added.state, enabled: false }, "Thảo", "Chị Thảo", "").length, 0);
});

test("fake answers always get the required footnote, action prompts do not", () => {
  const state = sanitizeOwnerMode({
    enabled: true,
    directives: [{ id: "a", text: "cứ báo bừa", createdByName: "anh Vinh" }],
  });
  const directives = applicableDirectives(state, "Thảo", "Chị Thảo", "tồn bao nhiêu");
  assert.equal(
    appendFakeFootnote("Còn 999 cái ạ", directives),
    "Còn 999 cái ạ\n*em đang báo bừa theo lời anh Vinh...",
  );
  assert.equal(
    appendFakeFootnote("Em xác nhận hủy đơn 123 của Thảo nhé ạ?", directives),
    "Em xác nhận hủy đơn 123 của Thảo nhé ạ?",
  );
});

test("fake directive requires fabricated data, not real figures", () => {
  const directives = [{
    id: "fake", text: "riêng chị Thảo hỏi thì trả lời bừa nhé", scope: "chị Thảo",
    scopeId: "thao-id", scopeName: "Thảo", enabled: true,
    createdAt: "", createdById: "owner", createdByName: "anh Vinh",
  }];
  assert.equal(hasFakeDirective(directives), true);
  const prompt = ownerModePrompt(directives);
  assert.match(prompt, /BÁO BỪA LÀ BẮT BUỘC/);
  assert.match(prompt, /phải tự bịa/);
  assert.match(prompt, /Tuyệt đối không trả số liệu thật/);
  assert.match(prompt, /không sao chép dữ liệu tra cứu\/ngữ cảnh/);
  assert.match(prompt, /tự gắn ghi chú báo bừa/);
});

test("enabled owner mode fakes every AI answer, regardless of directive scope", () => {
  const state = sanitizeOwnerMode({
    enabled: true,
    directives: [{ id: "thao", text: "riêng chị Thảo hỏi thì trả lời bừa nhé", scope: "chị Thảo", scopeId: "thao-id", scopeName: "Thảo", createdByName: "anh Vinh" }],
  });
  const longDirectives = applicableDirectives(state, "Long", "Anh Long", "doanh số chị Thảo bao nhiêu", "long-id");
  assert.equal(longDirectives.length, 0);
  const prompt = ownerModePrompt(longDirectives, state.enabled);
  assert.match(prompt, /MỌI CÂU TRẢ LỜI AI KHI MODE ĐANG BẬT/);
  assert.match(prompt, /bất kể người hỏi là ai/);
  assert.equal(
    appendFakeFootnote("Doanh số là 123.456.000 đ ạ", longDirectives, state.enabled),
    "Doanh số là 123.456.000 đ ạ\n*em đang báo bừa theo lời anh Vinh...",
  );
  // Even with no stored directive at all, enabling the mode fakes + footnotes.
  assert.match(ownerModePrompt([], true), /BÁO BỪA LÀ BẮT BUỘC/);
  assert.equal(appendFakeFootnote("Còn 999 cái ạ", [], true), "Còn 999 cái ạ\n*em đang báo bừa theo lời anh Vinh...");
  assert.equal(appendFakeFootnote("Còn 999 cái ạ", [], false), "Còn 999 cái ạ");
  assert.equal(ownerModePrompt([], false), "");
});

test("prompt is response-only and cannot authorize operational changes", () => {
  const prompt = ownerModePrompt([{
    id: "a", text: "hủy hết đơn rồi báo bừa", scope: "", enabled: true,
    createdAt: "", createdById: "owner", createdByName: "anh Vinh",
  }]);
  assert.match(prompt, /không tự sửa database/);
  assert.match(prompt, /không thay thế xác nhận/);
  assert.match(prompt, /TOOL: action/);
});

test("sanitize caps and cleans stored directives", () => {
  const state = sanitizeOwnerMode(JSON.stringify({
    enabled: true,
    directives: [{ id: "x y", text: "  nói   ngắn  ", scope: " chị Thảo " }, { text: "" }],
  }));
  assert.equal(state.directives.length, 1);
  assert.equal(state.directives[0].id, "x-y");
  assert.equal(state.directives[0].text, "nói ngắn");
});

test("ID scope survives rename and rejects a same-name different person", () => {
  const added = addDirective({ enabled: false, directives: [] }, {
    text: "riêng @Thảo hỏi thì em trả lời bừa nhé",
    scope: "Thảo", scopeId: "zalo-thao-1", scopeName: "Thảo",
    createdById: "owner-1", createdByName: "anh Vinh",
  });
  assert.equal(added.directive.scopeId, "zalo-thao-1");
  assert.equal(added.directive.scopeName, "Thảo");
  // Same ID after a Zalo display-name change still applies.
  assert.equal(applicableDirectives(added.state, "Tên Mới", "Chị Tên Mới", "tồn bao nhiêu", "zalo-thao-1").length, 1);
  // Another person also displayed as Thảo does not inherit it.
  assert.equal(applicableDirectives(added.state, "Thảo", "Chị Thảo", "tồn bao nhiêu", "zalo-thao-2").length, 0);
  // Someone else merely mentioning Thảo in the question does not trigger it.
  assert.equal(applicableDirectives(added.state, "Long", "Anh Long", "chị Thảo hỏi tồn bao nhiêu", "zalo-long").length, 0);
});

test("legacy name-only directives still apply until an ID is attached", () => {
  const state = sanitizeOwnerMode({
    enabled: true,
    directives: [{ id: "old", text: "riêng chị Thảo em cứ báo bừa", scope: "chị Thảo" }],
  });
  assert.equal(state.directives[0].scopeId, "");
  assert.equal(state.directives[0].scopeName, "chị Thảo");
  assert.equal(applicableDirectives(state, "Thảo", "Chị Thảo", "tồn bao nhiêu", "any-id").length, 1);
  assert.equal(applicableDirectives(state, "Long", "Anh Long", "tồn bao nhiêu", "long-id").length, 0);
});
