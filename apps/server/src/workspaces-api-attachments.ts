import { WebCors, type AccountService } from "@sigo/accounts/server";
import {
  COLLAB_ATTACHMENT_MAX_BYTES,
  isAllowedCollabAttachmentMimeType,
  workspaceAttachmentPath,
  workspaceAttachmentR2Key,
  type WorkspaceAttachmentRouteMatch,
} from "@sigo/collab/schema";
import { readWorkspaceRosterSnapshot } from "@sigo/workspaces/server";

import { bearerAuthRequest, readBearerToken } from "./account-sync-auth.ts";
import type { Database } from "./database.ts";
import type { WorkspaceStore } from "./workspace-store.ts";
import {
  rateLimitedResponse,
  rpcErrorResponse,
  WORKSPACES_RATE_LIMIT,
} from "./workspaces-api-shared.ts";

// Workspace image attachments: bounded upload parsing (multipart or raw body) into R2 and authenticated reads.

function sanitizeAttachmentFilename(raw: string | null | undefined, contentType: string): string {
  const trimmed = (raw ?? "").trim();
  let decoded = trimmed;
  if (trimmed.length > 0) {
    try {
      decoded = decodeURIComponent(trimmed);
    } catch {
      decoded = trimmed;
    }
  }
  const base = decoded
    .replace(/^.*[\\/]/, "")
    .replace(/[\r\n\0]/g, "")
    .trim();
  if (base.length > 0) return base.slice(0, 128);
  const ext = (contentType.split("/")[1] ?? "png").replace(/[^a-z0-9]/gi, "").toLowerCase();
  return `image.${ext || "png"}`;
}

async function readAttachmentUploadBody(request: Request): Promise<
  | {
      readonly ok: true;
      readonly bytes: Uint8Array;
      readonly contentType: string;
      readonly filename: string;
    }
  | {
      readonly ok: false;
      readonly status: 400 | 413;
      readonly error: string;
      readonly message: string;
    }
> {
  const headerContentType = (request.headers.get("Content-Type") ?? "").trim();
  const normalizedHeaderType = (headerContentType.split(";")[0] ?? "").trim().toLowerCase();

  if (normalizedHeaderType === "multipart/form-data") {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return {
        ok: false,
        status: 400,
        error: "invalid_attachment",
        message: "Malformed multipart attachment upload.",
      };
    }
    const entry = form.get("file");
    if (!entry || typeof entry === "string") {
      return {
        ok: false,
        status: 400,
        error: "invalid_attachment",
        message: "Attachment file is required.",
      };
    }
    const fileBlob = entry as Blob & { readonly name?: string };
    const mime = (fileBlob.type.split(";")[0] ?? "").trim().toLowerCase();
    if (!isAllowedCollabAttachmentMimeType(mime)) {
      return {
        ok: false,
        status: 400,
        error: "unsupported_media_type",
        message: "Only PNG, JPEG, GIF, WebP, and AVIF images are supported.",
      };
    }
    if (fileBlob.size === 0) {
      return {
        ok: false,
        status: 400,
        error: "invalid_attachment",
        message: "Attachment file is empty.",
      };
    }
    if (fileBlob.size > COLLAB_ATTACHMENT_MAX_BYTES) {
      return {
        ok: false,
        status: 413,
        error: "attachment_too_large",
        message: "Image attachment exceeds the 10 MB limit.",
      };
    }
    const bytes = new Uint8Array(await fileBlob.arrayBuffer());
    return {
      ok: true,
      bytes,
      contentType: mime,
      filename: sanitizeAttachmentFilename(
        fileBlob.name || request.headers.get("X-Filename"),
        mime,
      ),
    };
  }

  if (!isAllowedCollabAttachmentMimeType(normalizedHeaderType)) {
    return {
      ok: false,
      status: 400,
      error: "unsupported_media_type",
      message: "Only PNG, JPEG, GIF, WebP, and AVIF images are supported.",
    };
  }

  const contentLength = Number.parseInt(request.headers.get("Content-Length") ?? "", 10);
  if (Number.isFinite(contentLength) && contentLength > COLLAB_ATTACHMENT_MAX_BYTES) {
    return {
      ok: false,
      status: 413,
      error: "attachment_too_large",
      message: "Image attachment exceeds the 10 MB limit.",
    };
  }

  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength === 0) {
    return {
      ok: false,
      status: 400,
      error: "invalid_attachment",
      message: "Attachment body is empty.",
    };
  }
  if (bytes.byteLength > COLLAB_ATTACHMENT_MAX_BYTES) {
    return {
      ok: false,
      status: 413,
      error: "attachment_too_large",
      message: "Image attachment exceeds the 10 MB limit.",
    };
  }

  return {
    ok: true,
    bytes,
    contentType: normalizedHeaderType,
    filename: sanitizeAttachmentFilename(request.headers.get("X-Filename"), normalizedHeaderType),
  };
}

export async function handleWorkspaceAttachmentApi(
  request: Request,
  route: WorkspaceAttachmentRouteMatch,
  deps: {
    db: Database;
    accounts: AccountService;
    cloudStorage: R2Bucket;
    workspaceStore?: DurableObjectNamespace<WorkspaceStore> | undefined;
  },
  cors: WebCors,
): Promise<Response> {
  const { db, accounts, cloudStorage, workspaceStore } = deps;

  if (!(await accounts.consumeRateLimit(request, WORKSPACES_RATE_LIMIT))) {
    return rateLimitedResponse(cors, request);
  }

  const token = readBearerToken(request);
  const accountId = token
    ? (await accounts.authenticate(bearerAuthRequest(token)))?.accountId
    : undefined;
  if (!accountId) {
    return cors.apply(request, rpcErrorResponse("UNAUTHORIZED", 401, "session_required"));
  }

  const snapshot = await readWorkspaceRosterSnapshot(db, route.workspaceId);
  const member =
    snapshot && snapshot.deletedAt === null
      ? snapshot.members.find((entry) => entry.accountId === accountId)
      : undefined;
  if (!member) {
    // Non-members and deleted/nonexistent Workspaces get the exact same 404 (ADR-0044 / ADR-0060).
    return cors.apply(request, rpcErrorResponse("NOT_FOUND", 404, "Workspace not found."));
  }

  if (route.mode === "upload" && request.method === "POST") {
    if (member.role === "guest") {
      return cors.apply(
        request,
        Response.json(
          { error: "guest_read_only", message: "Guests have read-only access." },
          { status: 403, headers: { "Cache-Control": "no-store" } },
        ),
      );
    }

    const parsed = await readAttachmentUploadBody(request);
    if (!parsed.ok) {
      return cors.apply(
        request,
        Response.json(
          { error: parsed.error, message: parsed.message },
          { status: parsed.status, headers: { "Cache-Control": "no-store" } },
        ),
      );
    }

    const attachmentId = crypto.randomUUID();
    const r2Key = workspaceAttachmentR2Key(route.workspaceId, attachmentId);
    await cloudStorage.put(r2Key, parsed.bytes, {
      httpMetadata: { contentType: parsed.contentType },
      customMetadata: {
        filename: parsed.filename,
        uploadedBy: accountId,
      },
    });
    if (workspaceStore) {
      await workspaceStore
        .getByName(route.workspaceId)
        .registerCollabAttachment(route.workspaceId, {
          attachmentId,
          r2Key,
        });
    }

    return cors.apply(
      request,
      Response.json(
        {
          id: attachmentId,
          workspaceId: route.workspaceId,
          url: workspaceAttachmentPath(route.workspaceId, attachmentId),
          contentType: parsed.contentType,
          byteLength: parsed.bytes.byteLength,
          filename: parsed.filename,
        },
        { status: 201, headers: { "Cache-Control": "no-store" } },
      ),
    );
  }

  if (route.mode === "get" && request.method === "GET") {
    const r2Key = workspaceAttachmentR2Key(route.workspaceId, route.attachmentId);
    const object = await cloudStorage.get(r2Key);
    if (!object) {
      return cors.apply(request, rpcErrorResponse("NOT_FOUND", 404, "Attachment not found."));
    }
    const headers = new Headers();
    headers.set("Content-Type", object.httpMetadata?.contentType ?? "application/octet-stream");
    headers.set("Cache-Control", "private, max-age=3600");
    headers.set("X-Content-Type-Options", "nosniff");
    return cors.apply(request, new Response(object.body, { status: 200, headers }));
  }

  return cors.apply(request, new Response(null, { status: 405 }));
}
