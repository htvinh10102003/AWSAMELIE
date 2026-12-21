import assert from "node:assert/strict";
import test from "node:test";
import {
  assertDriveFileScope,
  buildDriveAuthorizationUrl,
  DRIVE_FILE_SCOPE,
  exchangeDriveAuthorizationCode,
  parseDriveOAuthState,
  pkceChallenge,
  verifyOrCreateDriveRoot,
} from "./drive-oauth.ts";

test("authorization URL requests only drive.file with offline consent and PKCE", async () => {
  const challenge = await pkceChallenge("a".repeat(64));
  const url = new URL(buildDriveAuthorizationUrl({
    clientId: "client-id",
    redirectUri: "https://example.supabase.co/functions/v1/get-upload-url",
    state: "state-value",
    codeChallenge: challenge,
  }));
  assert.equal(url.searchParams.get("scope"), DRIVE_FILE_SCOPE);
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.equal(url.searchParams.get("prompt"), "consent");
  assert.equal(url.searchParams.get("include_granted_scopes"), "false");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.ok(challenge.length >= 43);
});

test("OAuth state expires and scope cannot broaden", () => {
  assert.throws(() => parseDriveOAuthState(JSON.stringify({
    state: "s".repeat(40),
    codeVerifier: "v".repeat(64),
    ownerId: "owner-1",
    expiresAt: "2026-12-21T00:00:00.000Z",
  }), new Date("2026-12-21T00:01:00.000Z")), /hết hạn/);
  assert.deepEqual(assertDriveFileScope(DRIVE_FILE_SCOPE), [DRIVE_FILE_SCOPE]);
  assert.throws(() => assertDriveFileScope(`${DRIVE_FILE_SCOPE} https://www.googleapis.com/auth/drive`), /rộng hơn/);
  assert.throws(() => assertDriveFileScope("openid email"), /chưa cấp/);
});

test("code exchange sends PKCE verifier and requires refresh token", async () => {
  let sentBody = "";
  const result = await exchangeDriveAuthorizationCode({
    code: "auth-code",
    clientId: "client-id",
    clientSecret: "client-secret",
    redirectUri: "https://example.supabase.co/functions/v1/get-upload-url",
    codeVerifier: "v".repeat(64),
    fetchImpl: async (_url, init) => {
      sentBody = String(init.body);
      return Response.json({
        access_token: "access-token",
        refresh_token: "refresh-token",
        scope: DRIVE_FILE_SCOPE,
      });
    },
  });
  assert.equal(result.refreshToken, "refresh-token");
  assert.match(sentBody, /code_verifier=v{64}/);
  assert.match(sentBody, /grant_type=authorization_code/);

  await assert.rejects(() => exchangeDriveAuthorizationCode({
    code: "auth-code",
    clientId: "client-id",
    clientSecret: "client-secret",
    redirectUri: "https://example.supabase.co/functions/v1/get-upload-url",
    codeVerifier: "v".repeat(64),
    fetchImpl: async () => Response.json({ access_token: "access-token", scope: DRIVE_FILE_SCOPE }),
  }), /refresh token/);
});

test("accessible existing root is reused", async () => {
  const result = await verifyOrCreateDriveRoot({
    accessToken: "access-token",
    currentRootFolderId: "root-folder-id",
    fetchImpl: async () => Response.json({
      id: "root-folder-id",
      name: "Video khiếu nại",
      mimeType: "application/vnd.google-apps.folder",
      trashed: false,
    }),
  });
  assert.deepEqual(result, {
    rootFolderId: "root-folder-id",
    createdRoot: false,
    rootFolderName: "Video khiếu nại",
  });
});

test("inaccessible manual root is replaced by an app-created root", async () => {
  const calls = [];
  const result = await verifyOrCreateDriveRoot({
    accessToken: "access-token",
    currentRootFolderId: "manual-root-id",
    fetchImpl: async (url, init = {}) => {
      calls.push({ url: String(url), method: init.method || "GET", body: init.body });
      if ((init.method || "GET") === "GET") return Response.json({ error: { message: "not found" } }, { status: 404 });
      return Response.json({
        id: "app-root-id",
        name: "WMS Video khiếu nại",
        mimeType: "application/vnd.google-apps.folder",
      });
    },
  });
  assert.equal(result.rootFolderId, "app-root-id");
  assert.equal(result.createdRoot, true);
  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(calls[1].body).name, "WMS Video khiếu nại");
});
