import assert from 'node:assert/strict';
import test from 'node:test';
import { shareDriveAnyoneViewer } from './driveSharing.js';

const jsonResponse = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

test('tạo quyền anyone reader khi link Drive chưa được chia sẻ', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return calls.length === 1
      ? jsonResponse({ permissions: [{ type: 'user', role: 'owner' }] })
      : jsonResponse({ id: 'anyone', type: 'anyone', role: 'reader' });
  };

  const result = await shareDriveAnyoneViewer({
    accessToken: 'token',
    fileId: 'file 1',
    fetchImpl,
  });

  assert.deepEqual(result, { fileId: 'file 1', alreadyShared: false });
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /files\/file%201\/permissions/);
  assert.equal(calls[1].options.method, 'POST');
  assert.deepEqual(JSON.parse(calls[1].options.body), {
    type: 'anyone',
    role: 'reader',
    allowFileDiscovery: false,
  });
});

test('không tạo quyền trùng khi anyone đã xem được', async () => {
  let calls = 0;
  const result = await shareDriveAnyoneViewer({
    accessToken: 'token',
    fileId: 'folder-1',
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse({ permissions: [{ type: 'anyone', role: 'reader' }] });
    },
  });

  assert.deepEqual(result, { fileId: 'folder-1', alreadyShared: true });
  assert.equal(calls, 1);
});

test('báo lỗi rõ khi Drive từ chối mở quyền', async () => {
  let calls = 0;
  await assert.rejects(
    shareDriveAnyoneViewer({
      accessToken: 'token',
      fileId: 'file-1',
      fetchImpl: async () => {
        calls += 1;
        return calls === 1
          ? jsonResponse({ permissions: [] })
          : jsonResponse({ error: { message: 'Sharing is disabled' } }, 403);
      },
    }),
    /Không mở được quyền ai có link cũng xem.*403.*Sharing is disabled/,
  );
});
