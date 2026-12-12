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

describe("Workspace attachment R2 endpoints", () => {
  it("stores images under workspaces/<id>/attachments/<attId>, allows Owner/Member upload and Member/Guest/JWT read, denies Guest upload (403) and non-members (404)", async () => {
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
      body: JSON.stringify({ name: "Payments", key: "PAY", color: "tile-1" }),
    });
    expect(createdWs.status).toBe(201);
    const workspace = (await createdWs.json()) as { id: string };

    await addWorkspaceMember(d1, workspace.id, member, { invitedBy: owner });
    await addWorkspaceMember(d1, workspace.id, guest, { role: "guest", via: "link" });

    // Unauthenticated upload returns 401.
    const unauthUpload = await service.dispatchApi(workspaceAttachmentUploadPath(workspace.id), {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: SAMPLE_PNG,
    });
    expect(unauthUpload.status).toBe(401);

    // Non-member upload returns 404 (same as nonexistent Workspace).
    const outsiderUpload = await service.dispatchApi(workspaceAttachmentUploadPath(workspace.id), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${outsider.sessionToken}`,
        "Content-Type": "image/png",
      },
      body: SAMPLE_PNG,
    });
    expect(outsiderUpload.status).toBe(404);

    // Guest upload returns 403.
    const guestUpload = await service.dispatchApi(workspaceAttachmentUploadPath(workspace.id), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${guest.sessionToken}`,
        "Content-Type": "image/png",
      },
      body: SAMPLE_PNG,
    });
    expect(guestUpload.status).toBe(403);

    // Unsupported MIME type (SVG) is rejected with 400.
    const svgUpload = await service.dispatchApi(workspaceAttachmentUploadPath(workspace.id), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${member.sessionToken}`,
        "Content-Type": "image/svg+xml",
      },
      body: "<svg xmlns='http://www.w3.org/2000/svg'></svg>",
    });
    expect(svgUpload.status).toBe(400);

    // Member uploads raw PNG with X-Filename.
    const uploadRes = await service.dispatchApi(workspaceAttachmentUploadPath(workspace.id), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${member.sessionToken}`,
        "Content-Type": "image/png",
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

    // Multipart upload also works cleanly.
    const form = new FormData();
    form.append("file", new Blob([SAMPLE_PNG], { type: "image/png" }), "paste.png");
    const encodedForm = new Request("https://example.invalid/upload", {
      method: "POST",
      body: form,
    });
    const multipartRes = await service.dispatchApi(workspaceAttachmentUploadPath(workspace.id), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": encodedForm.headers.get("Content-Type")!,
      },
      body: new Uint8Array(await encodedForm.arrayBuffer()),
    });
    expect(multipartRes.status).toBe(201);
    const multipartUploaded = workspaceAttachmentUploadResponseSchema.parse(
      await multipartRes.json(),
    );
    expect(multipartUploaded.filename).toBe("paste.png");
  });
});
