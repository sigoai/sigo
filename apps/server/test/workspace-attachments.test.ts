// Seam 1: built sigo-server + real D1 + real R2 (`CLOUD_STORAGE`) in Miniflare,
// testing authenticated Workspace attachment upload/read access control and R2 storage (SIGO-655).
import {
  workspaceAttachmentPath,
  workspaceAttachmentR2Key,
  workspaceAttachmentUploadPath,
  workspaceAttachmentUploadResponseSchema,
} from "@sigo/collab/schema";
import { afterEach, describe, expect, it } from "vitest";

import { createTestAccount, seedSigningKey, signWithTestKey } from "./accounts.ts";
import { startService, type TestService } from "./service.ts";
import { addWorkspaceMember } from "./workspaces.ts";

let activeService: TestService | undefined;

afterEach(async () => {
  await activeService?.dispose();
  activeService = undefined;
});

// Minimal valid 1x1 transparent PNG.
const SAMPLE_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

/** Every client says it; the test dispatcher does not by itself. */
const SAMPLE_PNG_LENGTH = String(SAMPLE_PNG.length);

describe("Workspace attachment R2 endpoints", () => {
  it("takes an upload with an ID of its own again, and gives that ID to nobody else", async () => {
    const service = await startService({ webOrigin: "https://app.sigo.test" });
    activeService = service;
    const d1 = await service.d1();
    await seedSigningKey(d1);
    const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const member = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const created = await service.dispatchApi("/v1/workspaces", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
    });
    const workspace = (await created.json()) as { id: string };
    await addWorkspaceMember(d1, workspace.id, member, { invitedBy: owner });
    const id = crypto.randomUUID();
    const put = (path: string, token: string, body: Uint8Array<ArrayBuffer> = SAMPLE_PNG) =>
      service.dispatchApi(path, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "image/png",
          "Content-Length": String(body.length),
          "X-Filename": "shot.png",
        },
        body,
      });
    const path = workspaceAttachmentPath(workspace.id, id);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await put(path, owner.sessionToken);
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({ id, url: path, filename: "shot.png" });
    }
    expect((await put(path, member.sessionToken)).status).toBe(409);
    expect((await put(path, owner.sessionToken, SAMPLE_PNG.slice(1))).status).toBe(409);
    const named = workspaceAttachmentPath(workspace.id, "not-a-uuid");
    expect((await put(named, owner.sessionToken)).status).toBe(405);
  });

  it("stores images under workspaces/<id>/attachments/<attId>, lets every member, also a Guest, upload and read, and denies non-members (404)", async () => {
    const service = await startService({ webOrigin: "https://app.sigo.test" });
    activeService = service;
    const d1 = await service.d1();
    await seedSigningKey(d1);

    const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const member = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const guest = await createTestAccount(d1, { name: "Sam Guest", email: "sam@example.com" });
    const outsider = await createTestAccount(d1, { name: "Outsider", email: "out@example.com" });

    const createdWs = await service.dispatchApi("/v1/workspaces", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
    });
    expect(createdWs.status).toBe(201);
    const workspace = (await createdWs.json()) as { id: string };

    await addWorkspaceMember(d1, workspace.id, member, { invitedBy: owner });
    await addWorkspaceMember(d1, workspace.id, guest, { role: "guest", via: "link" });

    // Unauthenticated upload returns 401.
    const unauthUpload = await service.dispatchApi(workspaceAttachmentUploadPath(workspace.id), {
      method: "POST",
      headers: { "Content-Type": "image/png", "Content-Length": SAMPLE_PNG_LENGTH },
      body: SAMPLE_PNG,
    });
    expect(unauthUpload.status).toBe(401);

    // Non-member upload returns 404 (same as nonexistent Workspace).
    const outsiderUpload = await service.dispatchApi(workspaceAttachmentUploadPath(workspace.id), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${outsider.sessionToken}`,
        "Content-Type": "image/png",
        "Content-Length": SAMPLE_PNG_LENGTH,
      },
      body: SAMPLE_PNG,
    });
    expect(outsiderUpload.status).toBe(404);

    // A Guest uploads too: a comment may carry a file.
    const guestUpload = await service.dispatchApi(workspaceAttachmentUploadPath(workspace.id), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${guest.sessionToken}`,
        "Content-Type": "image/png",
        "Content-Length": SAMPLE_PNG_LENGTH,
      },
      body: SAMPLE_PNG,
    });
    expect(guestUpload.status).toBe(201);

    // Member uploads raw PNG with X-Filename.
    const uploadRes = await service.dispatchApi(workspaceAttachmentUploadPath(workspace.id), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${member.sessionToken}`,
        "Content-Type": "image/png",
        "Content-Length": SAMPLE_PNG_LENGTH,
        "X-Filename": encodeURIComponent("safari-17-trace.png"),
      },
      body: SAMPLE_PNG,
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = workspaceAttachmentUploadResponseSchema.parse(await uploadRes.json());
    expect(uploaded.workspaceId).toBe(workspace.id);
    expect(uploaded.contentType).toBe("image/png");
    expect(uploaded.byteLength).toBe(SAMPLE_PNG.byteLength);
    expect(uploaded.filename).toBe("safari-17-trace.png");
    expect(uploaded.url).toBe(workspaceAttachmentPath(workspace.id, uploaded.id));

    // Verify stored in R2 under `workspaces/<workspaceId>/attachments/<attachmentId>`.
    const bucket = await service.r2();
    const r2Object = await bucket.get(workspaceAttachmentR2Key(workspace.id, uploaded.id));
    expect(r2Object).not.toBeNull();
    expect(new Uint8Array(await r2Object!.arrayBuffer())).toEqual(SAMPLE_PNG);

    const archive = await service.miniflare.getR2Bucket("FILES", "file-archive");
    const prefix = `v1/local/${workspace.id}/`;
    expect((await archive.list({ prefix: prefix + "bytes/" })).objects).toHaveLength(1);
    expect((await archive.list({ prefix: prefix + "refs/" })).objects).toHaveLength(2);

    // Owner, Guest, and Desktop Account JWT can read the exact PNG bytes.
    const ownerRead = await service.dispatchApi(uploaded.url, {
      method: "GET",
      headers: { Authorization: `Bearer ${owner.sessionToken}` },
    });
    expect(ownerRead.status).toBe(200);
    expect(ownerRead.headers.get("Content-Type")).toBe("image/png");
    expect(new Uint8Array(await ownerRead.arrayBuffer())).toEqual(SAMPLE_PNG);

    const guestRead = await service.dispatchApi(uploaded.url, {
      method: "GET",
      headers: { Authorization: `Bearer ${guest.sessionToken}` },
    });
    expect(guestRead.status).toBe(200);
    expect(new Uint8Array(await guestRead.arrayBuffer())).toEqual(SAMPLE_PNG);

    const desktopJwt = await signWithTestKey(
      {
        sub: member.accountId,
        iss: service.origin.origin,
        aud: service.origin.origin,
        exp: Math.floor(Date.now() / 1000) + 600,
      },
      "JWT",
    );
    const jwtRead = await service.dispatchApi(uploaded.url, {
      method: "GET",
      headers: { Authorization: `Bearer ${desktopJwt}` },
    });
    expect(jwtRead.status).toBe(200);

    // Non-member read returns 404 (never reveals existence); unauthenticated returns 401.
    const outsiderRead = await service.dispatchApi(uploaded.url, {
      method: "GET",
      headers: { Authorization: `Bearer ${outsider.sessionToken}` },
    });
    expect(outsiderRead.status).toBe(404);

    const unauthRead = await service.dispatchApi(uploaded.url, { method: "GET" });
    expect(unauthRead.status).toBe(401);
  });

  it("serves everything but today's image types only as a download that no browser runs or guesses", async () => {
    const { upload, read, outsider, guest, member } = await openWorkspace();
    const page = "<script>alert(document.domain)</script>";
    for (const [type, name] of [
      ["text/html", "report.html"],
      ["image/svg+xml", "logo.svg"],
      ["application/xhtml+xml", "page.xhtml"],
      ["application/pdf", "invoice.pdf"],
      ["text/javascript; charset=utf-8", "run.js"],
      ["image/png, text/html", "both.png"],
      ["", "nothing"],
    ] as const) {
      const response = await upload(guest, page, { "Content-Type": type, "X-Filename": name });
      expect(response.status).toBe(201);
      const { url } = workspaceAttachmentUploadResponseSchema.parse(await response.json());
      const served = await read(member, url);
      expect(served.status).toBe(200);
      expect(served.headers.get("Content-Type")).toBe("application/octet-stream");
      expect(served.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(served.headers.get("Content-Security-Policy")).toBe("default-src 'none'; sandbox");
      expect(served.headers.get("Content-Disposition")).toBe(
        `attachment; filename="${name}"; filename*=UTF-8''${name}`,
      );
      expect(await served.text()).toBe(page);
      expect((await read(outsider, url)).status).toBe(404);
    }

    // An image that is none: it stays an image for the browser, which must not guess.
    const fake = await upload(guest, page, { "Content-Type": "image/png", "X-Filename": "a.png" });
    const { url } = workspaceAttachmentUploadResponseSchema.parse(await fake.json());
    const served = await read(member, url);
    expect(served.headers.get("Content-Type")).toBe("image/png");
    expect(served.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(served.headers.get("Content-Security-Policy")).toBe("default-src 'none'; sandbox");
  });

  it("takes the type from the image list again when it serves, whatever R2 holds", async () => {
    const { service, workspaceId, read, member } = await openWorkspace();
    const id = "11111111-1111-4111-8111-111111111111";
    await (
      await service.r2()
    ).put(workspaceAttachmentR2Key(workspaceId, id), "<b>hi</b>", {
      httpMetadata: { contentType: "text/html" },
    });
    const served = await read(member, workspaceAttachmentPath(workspaceId, id));
    expect(served.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(served.headers.get("Content-Disposition")).toMatch(/^attachment;/);
  });

  it("gives a file a name that cannot break the header or pass for another type", async () => {
    const { upload, read, guest } = await openWorkspace();
    const nameOf = async (sent: string) => {
      const response = await upload(guest, "x", {
        "Content-Type": "application/zip",
        "X-Filename": sent,
      });
      const { url, filename } = workspaceAttachmentUploadResponseSchema.parse(
        await response.json(),
      );
      return { filename, header: (await read(guest, url)).headers.get("Content-Disposition") };
    };
    expect(await nameOf(encodeURIComponent('../../a"; x="b\r\nSet-Cookie: c=1.zip'))).toEqual({
      filename: 'a"; x="bSet-Cookie: c=1.zip',
      header: `attachment; filename="a_; x=_bSet-Cookie: c=1.zip"; filename*=UTF-8''a%22%3B%20x%3D%22bSet-Cookie%3A%20c%3D1.zip`,
    });
    // U+202E turns the rest of a name around: `photo-exe.png` for what ends in `.exe`.
    expect((await nameOf(encodeURIComponent("photo-\u202Egnp.exe"))).filename).toBe(
      "photo-gnp.exe",
    );
    expect((await nameOf(encodeURIComponent("\u8BB0\u5F55.zip"))).header).toBe(
      `attachment; filename="__.zip"; filename*=UTF-8''%E8%AE%B0%E5%BD%95.zip`,
    );
    expect((await nameOf("%E0%A4%A")).filename).toBe("%E0%A4%A");
    expect((await nameOf("")).filename).toBe("file");
  });

  it("takes up to 25 MB, and refuses more and nothing at all", async () => {
    const { service, workspaceId, upload, guest } = await openWorkspace();
    const type = { "Content-Type": "application/octet-stream" };
    const most = 25 * 1024 * 1024;
    const largest = await upload(guest, new Uint8Array(most), type);
    expect(largest.status).toBe(201);
    expect(await largest.json()).toMatchObject({ byteLength: most });

    const larger = await upload(guest, new Uint8Array(most + 1), type);
    expect(larger.status).toBe(413);
    expect(await larger.json()).toMatchObject({ error: "attachment_too_large" });
    expect((await upload(guest, "", type)).status).toBeGreaterThanOrEqual(400);

    const { objects } = await (
      await service.r2()
    ).list({
      prefix: `workspaces/${workspaceId}/attachments/`,
    });
    expect(objects.map(({ size }) => size)).toEqual([most]);
  });

  it("refuses an upload that does not say its size", async () => {
    const { service, workspaceId, guest } = await openWorkspace();
    const response = await service.dispatchApi(workspaceAttachmentUploadPath(workspaceId), {
      method: "POST",
      headers: { Authorization: `Bearer ${guest.sessionToken}` },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("abc"));
          controller.close();
        },
      }),
      duplex: "half",
    });
    expect(response.status).toBe(411);
  });
});

async function openWorkspace() {
  const service = await startService({ webOrigin: "https://app.sigo.test" });
  activeService = service;
  const d1 = await service.d1();
  const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
  const member = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
  const guest = await createTestAccount(d1, { name: "Sam", email: "sam@example.com" });
  const outsider = await createTestAccount(d1, { name: "Out", email: "out@example.com" });
  const created = await service.dispatchApi("/v1/workspaces", {
    method: "POST",
    headers: { Authorization: `Bearer ${owner.sessionToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
  });
  const { id: workspaceId } = (await created.json()) as { id: string };
  await addWorkspaceMember(d1, workspaceId, member, { invitedBy: owner });
  await addWorkspaceMember(d1, workspaceId, guest, { role: "guest", via: "link" });
  type Person = typeof owner;
  return {
    service,
    workspaceId,
    member,
    guest,
    outsider,
    upload: (person: Person, body: string | Uint8Array, headers: Record<string, string>) =>
      service.dispatchApi(workspaceAttachmentUploadPath(workspaceId), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${person.sessionToken}`,
          "Content-Length": String(body.length),
          ...headers,
        },
        body,
      }),
    read: (person: Person, url: string) =>
      service.dispatchApi(url, { headers: { Authorization: `Bearer ${person.sessionToken}` } }),
  };
}
