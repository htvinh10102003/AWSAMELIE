import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXPIRED_AUTH_LINK_MESSAGE,
  NOT_PROVISIONED_MESSAGE,
  RECOVERY_NEUTRAL_MESSAGE,
  authErrorCodeForError,
  isApprovedWmsUser,
  mapAuthError,
  safeNextPath,
  validateNewPassword,
} from './authFlow.js';

test('safeNextPath giữ path nội bộ hợp lệ, kể cả query/hash và location object', () => {
  assert.equal(safeNextPath('/order-report-special'), '/order-report-special');
  assert.equal(safeNextPath('/mobile?tab=packing#top'), '/mobile?tab=packing#top');
  assert.equal(safeNextPath('/auth/nhanh/callback'), '/auth/nhanh/callback');
  assert.equal(
    safeNextPath({ pathname: '/admin', search: '?tab=users', hash: '#list' }),
    '/admin?tab=users#list',
  );
});

test('safeNextPath chặn open redirect và vòng lặp auth', () => {
  const unsafe = [
    'https://evil.example/phish',
    '//evil.example/phish',
    '/\\evil.example/phish',
    '\\\\evil.example\\phish',
    '/%2fevil.example/phish',
    '/%252fevil.example/phish',
    'javascript:alert(1)',
    '/login?next=/admin',
    '/auth/callback?next=/admin',
    '/auth/set-password?mode=recovery',
    '/',
    '',
    null,
    undefined,
    { pathname: '//evil.example' },
  ];
  for (const value of unsafe) {
    assert.equal(safeNextPath(value, '/mobile'), '/mobile', String(value));
  }
  assert.equal(safeNextPath('//evil.example', '//also-evil.example'), '/order-report-special');
});

test('isApprovedWmsUser nhận role hợp lệ, chặn status khác approved trong app_metadata', () => {
  assert.equal(
    isApprovedWmsUser({
      email: 'staff@example.com',
      app_metadata: { role: 'user', account_status: 'approved' },
    }),
    true,
  );
  assert.equal(
    isApprovedWmsUser({
      email: 'manager@example.com',
      app_metadata: { role: 'manager', account_status: 'approved' },
    }),
    true,
  );
  // Tài khoản cũ có role hợp lệ nhưng chưa có account_status vẫn vào
  // đúng quyền cũ; invite mới ghi approved rõ ràng.
  assert.equal(
    isApprovedWmsUser({ email: 'legacy@example.com', app_metadata: { role: 'admin' } }),
    true,
  );
  assert.equal(
    isApprovedWmsUser({
      email: 'pending@example.com',
      app_metadata: { role: 'user', account_status: 'pending' },
    }),
    false,
  );
  assert.equal(
    isApprovedWmsUser({
      email: 'bad-role@example.com',
      app_metadata: { role: 'root', account_status: 'approved' },
    }),
    false,
  );
  // user_metadata do người dùng tự sửa được nên không có giá trị cấp quyền.
  assert.equal(
    isApprovedWmsUser({
      email: 'spoof@example.com',
      app_metadata: {},
      user_metadata: { role: 'owner', account_status: 'approved' },
    }),
    false,
  );
});

test('isApprovedWmsUser miễn trừ duy nhất super owner, owner thường vẫn cần approved', () => {
  assert.equal(isApprovedWmsUser({ email: 'contact.hotavinh@gmail.com' }), true);
  assert.equal(isApprovedWmsUser({ email: ' Contact.HoTaVinh@Gmail.com ' }), true);
  assert.equal(
    isApprovedWmsUser({
      email: 'other-owner@example.com',
      app_metadata: { role: 'owner', account_status: 'pending' },
    }),
    false,
  );
  assert.equal(isApprovedWmsUser(null), false);
});

test('validateNewPassword bắt tối thiểu 8 ký tự và nhập lại khớp', () => {
  assert.equal(validateNewPassword('1234567', '1234567').ok, false);
  assert.deepEqual(validateNewPassword('12345678', '12345678'), { ok: true, error: '' });
  assert.equal(validateNewPassword('12345678', '12345679').ok, false);
  assert.equal(validateNewPassword('        ', '        ').ok, false);
  assert.equal(validateNewPassword(undefined, undefined).ok, false);
});

test('mapAuthError nhận diện email chưa được cấp tài khoản khi signup bị tắt', () => {
  assert.equal(
    mapAuthError(
      { error: 'access_denied', error_code: 'signup_disabled', error_description: 'Signups not allowed for this instance' },
      'oauth_callback',
    ),
    NOT_PROVISIONED_MESSAGE,
  );
  assert.equal(mapAuthError('not_provisioned', 'login'), NOT_PROVISIONED_MESSAGE);
  assert.equal(authErrorCodeForError({ code: 'signup_disabled' }), 'not_provisioned');
});

test('recovery: rate limit và email không tồn tại đều trung tính như nhau', () => {
  assert.equal(
    mapAuthError({ code: 'over_email_send_rate_limit', status: 429 }, 'recovery_request'),
    RECOVERY_NEUTRAL_MESSAGE,
  );
  assert.equal(mapAuthError({ code: 'user_not_found' }, 'recovery_request'), RECOVERY_NEUTRAL_MESSAGE);
  // Ngoài recovery, rate limit vẫn báo rõ để người dùng biết chờ.
  assert.match(mapAuthError({ status: 429 }, 'login'), /chờ vài phút/);
});

test('mapAuthError xử lý link hết hạn, sai mật khẩu và lỗi mật khẩu mới', () => {
  assert.equal(mapAuthError({ code: 'otp_expired' }, 'set_password'), EXPIRED_AUTH_LINK_MESSAGE);
  assert.equal(authErrorCodeForError({ code: 'flow_state_expired' }), 'link_expired');
  assert.equal(mapAuthError({ code: 'invalid_credentials' }, 'login'), 'Sai email hoặc mật khẩu.');
  assert.match(mapAuthError({ code: 'weak_password' }, 'set_password'), /ít nhất 8 ký tự/);
  assert.match(mapAuthError({ code: 'same_password' }, 'set_password'), /khác mật khẩu hiện tại/);
});

test('mapAuthError không phản chiếu raw message lạ ra giao diện', () => {
  const message = mapAuthError(
    { code: 'unexpected_failure', message: 'internal detail that must not leak' },
    'oauth_callback',
  );
  assert.equal(message, 'Không hoàn tất được đăng nhập Google. Vui lòng thử lại.');
  assert.equal(authErrorCodeForError({ code: 'provider_disabled' }), 'provider_disabled');
});
