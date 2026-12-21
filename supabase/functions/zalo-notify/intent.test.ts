import assert from "node:assert/strict";
import test from "node:test";
import { hasOtherMentionText, isImageLookupIntent } from "./intent.ts";

test("private reminder with anh/nhắn is not an image lookup", () => {
  const text = '@Bot WMS Announcement tí 14 giờ 5 phút nhắc a @My Love "Anh long là con bò" nhắn riêng cho anh nhé';
  assert.equal(isImageLookupIntent(text), false);
  assert.equal(hasOtherMentionText(text), true);
});

test("real image lookup phrases still match", () => {
  for (const text of [
    "tìm mẫu này giúp em",
    "ảnh này mã nào",
    "mã nào đây em",
    "em nhận được ảnh chưa",
    "check sản phẩm này là mã gì",
    "đây là mẫu nào",
  ]) assert.equal(isImageLookupIntent(text), true, text);
});

test("pronoun anh and nhắn riêng alone do not match", () => {
  assert.equal(isImageLookupIntent("nhắn riêng cho anh nhé"), false);
  assert.equal(isImageLookupIntent("anh chưa nhận được tin"), false);
  assert.equal(hasOtherMentionText("@Bot WMS Announcement check giúp anh"), false);
});
