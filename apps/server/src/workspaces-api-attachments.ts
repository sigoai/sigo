import { WebCors, type AccountService } from "@sigo/accounts/server";
import {
  COLLAB_ATTACHMENT_MAX_BYTES,
  isInlineAttachmentType,
  workspaceAttachmentPath,
  workspaceAttachmentR2Key,
  type WorkspaceAttachmentRouteMatch,
} from "@sigo/collab/schema";
import { queueLateWorkspacePurge, readWorkspaceRosterSnapshot } from "@sigo/workspaces/server";
import { z } from "zod";

import { bearerAuthRequest, readBearerToken } from "./account-sync-auth.ts";
import type { Database } from "./database.ts";
import { withWorkspaceRequest, type GrantNamespace } from "./workspace-admission.ts";
import { protectWorkspaceFile, type FileArchive } from "./workspace-files.ts";
import type { WorkspaceStore } from "./workspace-store.ts";
import {
  rateLimitedResponse,
  rpcErrorResponse,
  WORKSPACES_RATE_LIMIT,
} from "./workspaces-api-shared.ts";

// Workspace attachments: any member, also a Guest, uploads a file of any type into R2 and reads those of the Workspace.
// The bytes and the declared type come from people, so only today's image types are ever shown inline (ADR-0112).

const DOWNLOAD_TYPE = "application/octet-stream";

/** Characters that break a header, or turn a name around so that it looks like another type of file. */
const UNSAFE_NAME_CHARACTERS = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu;

function sanitizeAttachmentFilename(raw: string): string {
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // It was sent as it is.
  }
  const base = decoded
    .replace(UNSAFE_NAME_CHARACTERS, "")
    .replace(/^.*[\\/]/, "")
    .trim();
  // A cut can leave half a character at the end, which no header can carry.
  return base.slice(0, 128).replace(/[\uD800-\uDBFF]$/, "") || "file";
}

/** RFC 6266 and RFC 8187: the plain name for old readers, the real one for the others. */
function downloadDisposition(filename: string): string {
  const plain = filename.replace(/[^\x20-\x7e]|["\\%]/g, "_");
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${plain}"; filename*=UTF-8''${encoded}`;
}

type AttachmentUpload =
  | { readonly byteLength: number; readonly body: ReadableStream; readonly contentType: string }
  | { readonly status: 400 | 411 | 413; readonly error: string; readonly message: string };

/** The size is known before a byte is read, and `FixedLengthStream` lets no other size through. */
function readAttachmentUpload(request: Request): AttachmentUpload {
  const length = request.headers.get("Content-Length");
  if (length === null || !/^\d+$/.test(length)) {
    return {
      status: 411,
      error: "length_required",
      message: "An attachment upload has to say its size.",
    };
  }
  const byteLength = Number(length);
  if (byteLength > COLLAB_ATTACHMENT_MAX_BYTES) {
    return {
      status: 413,
      error: "attachment_too_large",
      message: "An attachment can have up to 25 MB.",
    };
  }
  if (byteLength === 0 || !request.body) {
    return { status: 400, error: "invalid_attachment", message: "Attachment body is empty." };
  }
  const declared = (request.headers.get("Content-Type") ?? "").split(";")[0] ?? "";
  return {
    byteLength,
    body: request.body.pipeThrough(new FixedLengthStream(byteLength)),
    contentType: isInlineAttachmentType(declared) ? declared.trim().toLowerCase() : DOWNLOAD_TYPE,
  };
}

/** Whether what is stored came from an earlier try of the same upload. */
async function isSameUpload(
  bucket: R2Bucket,
  key: string,
  byteLength: number,
  accountId: string,
): Promise<boolean> {
  const stored = await bucket.head(key);
  return stored?.size === byteLength && stored.customMetadata?.["uploadedBy"] === accountId;
}

function attachmentHeaders(object: R2ObjectBody): Headers {
  const stored = object.httpMetadata?.contentType ?? "";
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "X-Content-Type-Options": "nosniff",
  });
  if (isInlineAttachmentType(stored)) {
    headers.set("Content-Type", stored);
  } else {
    headers.set("Content-Type", DOWNLOAD_TYPE);
    headers.set(
      "Content-Disposition",
      downloadDisposition(object.customMetadata?.["filename"] ?? "file"),
    );
  }
  return headers;
}

export async function handleWorkspaceAttachmentApi(
  request: Request,
  route: WorkspaceAttachmentRouteMatch,
  deps: {
    grants: GrantNamespace;
    db: Database;
    accounts: AccountService;
    cloudStorage: R2Bucket;
    archive?: FileArchive | undefined;
    workspaceStore: DurableObjectNamespace<WorkspaceStore>;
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

  return withWorkspaceRequest(deps.grants, request, cors, route.workspaceId, async (bindingId) => {
    // `PUT` names the attachment itself, so an upload whose answer was lost can be sent again.
    const chosenId =
      route.mode === "get" &&
      request.method === "PUT" &&
      z.uuid().safeParse(route.attachmentId).success
        ? route.attachmentId
        : undefined;
    if (chosenId !== undefined || (route.mode === "upload" && request.method === "POST")) {
      const upload = readAttachmentUpload(request);
      if ("error" in upload) {
        const { status, error, message } = upload;
        return cors.apply(
          request,
          Response.json({ error, message }, { status, headers: { "Cache-Control": "no-store" } }),
        );
      }

      const filename = sanitizeAttachmentFilename(request.headers.get("X-Filename") ?? "");
      const attachmentId = chosenId ?? crypto.randomUUID();
      const r2Key = workspaceAttachmentR2Key(route.workspaceId, attachmentId);
      let failure: Response | undefined;
      await workspaceStore
        .getByName(bindingId)
        .registerCollabAttachment(route.workspaceId, { attachmentId, r2Key }, async () => {
          const stored = await cloudStorage.put(r2Key, upload.body, {
            onlyIf: { etagDoesNotMatch: "*" },
            httpMetadata: { contentType: upload.contentType },
            customMetadata: { filename, uploadedBy: accountId },
          });
          if (!stored && !(await isSameUpload(cloudStorage, r2Key, upload.byteLength, accountId))) {
            failure = cors.apply(
              request,
              Response.json(
                { error: "attachment_exists", message: "Another file has this ID already." },
                { status: 409 },
              ),
            );
            return;
          }
          if (await queueLateWorkspacePurge(db, route.workspaceId)) {
            await cloudStorage.delete(r2Key);
            failure = cors.apply(
              request,
              rpcErrorResponse("NOT_FOUND", 404, "Workspace not found."),
            );
            return;
          }
          if (deps.archive) {
            try {
              await protectWorkspaceFile(cloudStorage, r2Key, deps.archive);
            } catch {
              failure = cors.apply(
                request,
                Response.json(
                  {
                    error: "archive_unavailable",
                    message: "Could not protect this attachment. Retry the upload.",
                  },
                  { status: 503 },
                ),
              );
              return;
            }
          }
        });
      if (failure) return failure;
      return cors.apply(
        request,
        Response.json(
          {
            id: attachmentId,
            workspaceId: route.workspaceId,
            url: workspaceAttachmentPath(route.workspaceId, attachmentId),
            contentType: upload.contentType,
            byteLength: upload.byteLength,
            filename,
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
      return cors.apply(request, new Response(object.body, { headers: attachmentHeaders(object) }));
    }

    return cors.apply(request, new Response(null, { status: 405 }));
  });
}
