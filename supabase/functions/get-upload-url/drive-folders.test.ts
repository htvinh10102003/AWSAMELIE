import assert from "node:assert/strict";
import test from "node:test";
import {
  formatVnFolderDate,
  normalizeReturnCarrierCode,
  resolveComplaintDriveFolder,
} from "./drive-folders.ts";

function fakeDrive({ listDelayMs = 0 } = {}) {
  const folders = [];
  let seq = 0;
  const calls = { list: 0, create: 0, trash: 0 };

  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(String(url));
    const method = init.method || "GET";

    if (method === "GET" && parsed.pathname.endsWith("/drive/v3/files")) {
      calls.list += 1;
      const q = parsed.searchParams.get("q") || "";
      const name = q.match(/name = '((?:\\'|[^'])*)'/)?.[1]?.replace(/\\'/g, "'");
      const parent = q.match(/'((?:\\'|[^'])*)' in parents/)?.[1]?.replace(/\\'/g, "'");
      const snapshot = folders
        .filter((f) => !f.trashed && f.name === name && f.parents.includes(parent))
        .map((f) => ({ ...f, parents: [...f.parents] }));
      if (listDelayMs) await new Promise((resolve) => setTimeout(resolve, listDelayMs));
      return Response.json({ files: snapshot });
    }

    if (method === "POST" && parsed.pathname.endsWith("/drive/v3/files")) {
      calls.create += 1;
      const body = JSON.parse(String(init.body));
      seq += 1;
      const folder = {
        id: `folder-${seq}`,
        name: body.name,
        parents: body.parents,
        createdTime: new Date(Date.UTC(2026, 11, 21, 0, 0, seq)).toISOString(),
        trashed: false,
      };
      folders.push(folder);
      return Response.json(folder);
    }

    if (method === "PATCH") {
      calls.trash += 1;
      const id = decodeURIComponent(parsed.pathname.split("/").pop());
      const folder = folders.find((f) => f.id === id);
      if (folder) folder.trashed = true;
      return Response.json({ id, trashed: true });
    }

    return Response.json({ error: { message: "unexpected" } }, { status: 500 });
  };

  return { fetchImpl, folders, calls };
}

test("folder date uses Vietnam day boundary", () => {
  assert.equal(formatVnFolderDate(new Date("2026-12-21T16:59:59.000Z")), "21.12.2026");
  assert.equal(formatVnFolderDate(new Date("2026-12-21T17:00:00.000Z")), "22.12.2026");
});

test("return carrier code is normalized and required", () => {
  assert.equal(normalizeReturnCarrierCode(" spxvn 123 "), "SPXVN123");
  assert.throws(() => normalizeReturnCarrierCode(""), /Thiếu mã vận đơn trả/);
  assert.throws(() => normalizeReturnCarrierCode("SPX/VN"), /không hợp lệ/);
});

test("same day and same return code reuse folders", async () => {
  const drive = fakeDrive();
  const opts = {
    accessToken: "token",
    rootFolderId: "root",
    returnCarrierCode: "SPXVN123",
    now: new Date("2026-12-21T03:00:00.000Z"),
    fetchImpl: drive.fetchImpl,
  };
  const first = await resolveComplaintDriveFolder(opts);
  const second = await resolveComplaintDriveFolder(opts);

  assert.equal(first.folderPath, "21.12.2026/SPXVN123");
  assert.equal(second.folderId, first.folderId);
  assert.equal(second.reusedDateFolder, true);
  assert.equal(second.reusedReturnFolder, true);
  assert.equal(drive.calls.create, 2);
  assert.equal(drive.folders.filter((f) => !f.trashed).length, 2);
});

test("different return codes share date folder but get separate child folders", async () => {
  const drive = fakeDrive();
  const base = {
    accessToken: "token",
    rootFolderId: "root",
    now: new Date("2026-12-21T03:00:00.000Z"),
    fetchImpl: drive.fetchImpl,
  };
  const a = await resolveComplaintDriveFolder({ ...base, returnCarrierCode: "SPXVN1" });
  const b = await resolveComplaintDriveFolder({ ...base, returnCarrierCode: "SPXVN2" });

  assert.equal(a.dateFolderId, b.dateFolderId);
  assert.notEqual(a.folderId, b.folderId);
  assert.equal(drive.calls.create, 3);
});

test("concurrent uploads converge on one date and one return-code folder", async () => {
  const drive = fakeDrive({ listDelayMs: 5 });
  const opts = {
    accessToken: "token",
    rootFolderId: "root",
    returnCarrierCode: "SPXVN123",
    now: new Date("2026-12-21T03:00:00.000Z"),
    fetchImpl: drive.fetchImpl,
  };
  const [a, b] = await Promise.all([
    resolveComplaintDriveFolder(opts),
    resolveComplaintDriveFolder(opts),
  ]);

  assert.equal(a.folderId, b.folderId);
  assert.equal(drive.folders.filter((f) => !f.trashed && f.name === "21.12.2026").length, 1);
  assert.equal(drive.folders.filter((f) => !f.trashed && f.name === "SPXVN123").length, 1);
});

test("pre-existing duplicate folders use the oldest and create nothing", async () => {
  const drive = fakeDrive();
  drive.folders.push(
    { id: "date-new", name: "21.12.2026", parents: ["root"], createdTime: "2026-12-21T02:00:00.000Z", trashed: false },
    { id: "date-old", name: "21.12.2026", parents: ["root"], createdTime: "2026-12-21T01:00:00.000Z", trashed: false },
    { id: "code-old", name: "SPXVN123", parents: ["date-old"], createdTime: "2026-12-21T01:01:00.000Z", trashed: false },
  );
  const result = await resolveComplaintDriveFolder({
    accessToken: "token",
    rootFolderId: "root",
    returnCarrierCode: "SPXVN123",
    now: new Date("2026-12-21T03:00:00.000Z"),
    fetchImpl: drive.fetchImpl,
  });

  assert.equal(result.dateFolderId, "date-old");
  assert.equal(result.folderId, "code-old");
  assert.equal(drive.calls.create, 0);
});

test("Drive quota expiry is reported clearly", async () => {
  const fetchImpl = async () => Response.json({
    error: {
      message: "The user's Drive storage quota has been exceeded.",
      errors: [{ reason: "storageQuotaExceeded" }],
    },
  }, { status: 403 });

  await assert.rejects(
    resolveComplaintDriveFolder({
      accessToken: "token",
      rootFolderId: "root",
      returnCarrierCode: "SPXVN123",
      fetchImpl,
    }),
    /hết dung lượng hoặc gói cloud đã hết hạn/,
  );
});

import { deleteComplaintDriveAssets, extractDriveFileId } from "./drive-folders.ts";

function fakeDeleteDrive({ children = [], failDeleteId = "" } = {}) {
  const deleted = [];
  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(String(url));
    const method = init.method || "GET";
    if (method === "DELETE") {
      const id = decodeURIComponent(parsed.pathname.split("/").pop());
      if (id === failDeleteId) return Response.json({ error: { message: "boom" } }, { status: 500 });
      if (id === "missing-file-id") return Response.json({ error: { message: "not found" } }, { status: 404 });
      deleted.push(id);
      return new Response(null, { status: 204 });
    }
    if (method === "GET" && parsed.pathname.endsWith("/drive/v3/files")) {
      return Response.json({ files: children.filter((f) => !deleted.includes(f.id)) });
    }
    return Response.json({ error: { message: "unexpected" } }, { status: 500 });
  };
  return { fetchImpl, deleted };
}

test("extract Drive file id from stored URL", () => {
  assert.equal(extractDriveFileId("https://drive.google.com/file/d/abcDEF123_-xyz/view"), "abcDEF123_-xyz");
  assert.equal(extractDriveFileId(""), "");
});

test("delete complaint videos and empty return folder, never date folder", async () => {
  const drive = fakeDeleteDrive();
  const result = await deleteComplaintDriveAssets({
    accessToken: "token",
    fileIds: ["packing-file-id", "return-file-id", "packing-file-id"],
    returnFolderId: "return-folder-id",
    dateFolderId: "date-folder-id",
    fetchImpl: drive.fetchImpl,
  });
  assert.deepEqual(drive.deleted, ["packing-file-id", "return-file-id", "return-folder-id"]);
  assert.equal(result.folderDeleted, true);
});

test("folder with other files is kept after deleting complaint videos", async () => {
  const drive = fakeDeleteDrive({ children: [{ id: "other-file-id", name: "other.mp4" }] });
  const result = await deleteComplaintDriveAssets({
    accessToken: "token",
    fileIds: ["packing-file-id"],
    returnFolderId: "return-folder-id",
    dateFolderId: "date-folder-id",
    fetchImpl: drive.fetchImpl,
  });
  assert.deepEqual(drive.deleted, ["packing-file-id"]);
  assert.equal(result.folderDeleted, false);
  assert.equal(result.folderKeptReason, "folder_not_empty");
  assert.equal(result.remainingInFolder, 1);
});

test("shared return folder and date folder are never deleted", async () => {
  const shared = fakeDeleteDrive();
  const sharedResult = await deleteComplaintDriveAssets({
    accessToken: "token",
    fileIds: ["packing-file-id"],
    returnFolderId: "return-folder-id",
    dateFolderId: "date-folder-id",
    sharedReturnFolder: true,
    fetchImpl: shared.fetchImpl,
  });
  assert.equal(sharedResult.folderKeptReason, "shared_folder");
  assert.deepEqual(shared.deleted, ["packing-file-id"]);

  const date = fakeDeleteDrive();
  const dateResult = await deleteComplaintDriveAssets({
    accessToken: "token",
    fileIds: [],
    returnFolderId: "date-folder-id",
    dateFolderId: "date-folder-id",
    fetchImpl: date.fetchImpl,
  });
  assert.equal(dateResult.folderKeptReason, "date_folder");
  assert.deepEqual(date.deleted, []);
});

test("missing Drive file is idempotent, real Drive failure throws", async () => {
  const missing = fakeDeleteDrive();
  const result = await deleteComplaintDriveAssets({
    accessToken: "token",
    fileIds: ["missing-file-id"],
    fetchImpl: missing.fetchImpl,
  });
  assert.deepEqual(result.missingFileIds, ["missing-file-id"]);

  const failing = fakeDeleteDrive({ failDeleteId: "packing-file-id" });
  await assert.rejects(
    deleteComplaintDriveAssets({
      accessToken: "token",
      fileIds: ["packing-file-id"],
      returnFolderId: "return-folder-id",
      fetchImpl: failing.fetchImpl,
    }),
    /Drive API lỗi 500/,
  );
  assert.deepEqual(failing.deleted, []);
});
