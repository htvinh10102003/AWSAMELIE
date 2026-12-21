import test from 'node:test';
import assert from 'node:assert/strict';
import { buildComplaintDriveCopyText, driveFolderUrl, getComplaintDriveLinks } from './complaintDriveLinks.js';

test('tạo link thư mục mã đơn từ drive_return_folder_id', () => {
  assert.equal(driveFolderUrl('abc 123'), 'https://drive.google.com/drive/folders/abc%20123');
  const links = getComplaintDriveLinks({
    drive_return_folder_id: 'folder-1',
    packing_video_url: 'https://drive.google.com/file/d/packing/view',
    return_video_url: 'https://drive.google.com/file/d/return/view',
  });
  assert.deepEqual(links.map((x) => x.key), ['folder', 'packing', 'return']);
  assert.equal(links[0].url, 'https://drive.google.com/drive/folders/folder-1');
});

test('copy đủ mã trả, thư mục và hai video', () => {
  const text = buildComplaintDriveCopyText({
    hvc_code: 'SPXVN123',
    drive_return_folder_id: 'folder-1',
    packing_video_url: 'packing-url',
    return_video_url: 'return-url',
  });
  assert.equal(text, [
    'Mã vận đơn trả: SPXVN123',
    'Thư mục mã vận đơn trả: https://drive.google.com/drive/folders/folder-1',
    'Video đóng hàng: packing-url',
    'Video bóc hoàn: return-url',
  ].join('\n'));
});

test('bản ghi cũ thiếu thư mục vẫn copy được video', () => {
  assert.equal(buildComplaintDriveCopyText({ packing_video_url: 'packing-url' }), 'Video đóng hàng: packing-url');
  assert.equal(buildComplaintDriveCopyText({}), '');
});
