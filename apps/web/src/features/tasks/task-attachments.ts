import {
  COLLAB_ATTACHMENT_MAX_BYTES,
  isInlineAttachmentType,
  readWorkspaceAttachmentRoute,
  workspaceAttachmentUploadPath,
  workspaceAttachmentUploadResponseSchema,
  type WorkspaceAttachmentUploadResponse,
} from "@sigo/collab/schema";

// Workspace description attachment upload (with XHR progress), authenticated fetch -> Object URL,
// and deterministic presence palette mapping over Sigo label design tokens (SIGO-655).

const PRESENCE_COLOR_TOKENS: readonly string[] = [
  "var(--line-presence-1)",
  "var(--line-presence-2)",
  "var(--line-presence-3)",
  "var(--line-presence-4)",
];

/** Deterministically maps a member account ID or name to a Sigo presence token for live co-editing carets. */
export function pickCollabPresenceColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  const index = Math.abs(hash) % PRESENCE_COLOR_TOKENS.length;
  return PRESENCE_COLOR_TOKENS[index] ?? "var(--line-presence-1)";
}

export interface UploadWorkspaceAttachmentOptions {
  readonly serviceOrigin: string;
  readonly workspaceId: string;
  readonly file: File;
  readonly getToken: () => Promise<string>;
  readonly onProgress?: ((percent: number) => void) | undefined;
  readonly signal?: AbortSignal | undefined;
}

export function validateAttachmentFile(file: File): string | null {
  if (!isInlineAttachmentType(file.type)) {
    return "Only PNG, JPEG, GIF, WebP, and AVIF images can be uploaded.";
  }
  if (file.size === 0) {
    return "Cannot upload an empty image file.";
  }
  if (file.size > COLLAB_ATTACHMENT_MAX_BYTES) {
    return "Image exceeds the 25 MB upload limit.";
  }
  return null;
}

/** Uploads a file of any type to `POST /v1/workspaces/:id/attachments` with upload progress reporting. */
export async function uploadWorkspaceAttachment(
  options: UploadWorkspaceAttachmentOptions,
): Promise<WorkspaceAttachmentUploadResponse> {
  const token = await options.getToken();
  const url = `${options.serviceOrigin}${workspaceAttachmentUploadPath(options.workspaceId)}`;
  const filename = options.file.name || "pasted-image.png";
  const contentType = options.file.type || "application/octet-stream";

  if (typeof XMLHttpRequest !== "undefined") {
    return new Promise<WorkspaceAttachmentUploadResponse>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const abortHandler = () => {
        xhr.abort();
        reject(new Error("Upload canceled."));
      };
      if (options.signal) {
        if (options.signal.aborted) {
          reject(new Error("Upload canceled."));
          return;
        }
        options.signal.addEventListener("abort", abortHandler, { once: true });
      }
      const cleanup = () => {
        options.signal?.removeEventListener("abort", abortHandler);
      };

      xhr.upload.addEventListener("progress", (event) => {
        if (event.lengthComputable && event.total > 0) {
          const pct = Math.min(99, Math.max(1, Math.round((event.loaded / event.total) * 100)));
          options.onProgress?.(pct);
        }
      });

      xhr.addEventListener("load", () => {
        cleanup();
        if (xhr.status < 200 || xhr.status >= 300) {
          reject(new Error(`Image upload failed (${String(xhr.status)}).`));
          return;
        }
        try {
          const parsed = workspaceAttachmentUploadResponseSchema.parse(
            JSON.parse(xhr.responseText) as unknown,
          );
          options.onProgress?.(100);
          resolve(parsed);
        } catch {
          reject(new Error("Invalid upload response from server."));
        }
      });

      xhr.addEventListener("error", () => {
        cleanup();
        reject(new Error("Network error while uploading image."));
      });

      xhr.open("POST", url);
      xhr.setRequestHeader("Authorization", `Bearer ${token}`);
      xhr.setRequestHeader("Content-Type", contentType);
      xhr.setRequestHeader("X-Filename", encodeURIComponent(filename));
      xhr.send(options.file);
    });
  }

  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": contentType,
      "X-Filename": encodeURIComponent(filename),
    },
    body: options.file,
    ...(options.signal !== undefined && { signal: options.signal }),
  });
  if (!response.ok) {
    throw new Error(`Image upload failed (${String(response.status)}).`);
  }
  const parsed = workspaceAttachmentUploadResponseSchema.parse((await response.json()) as unknown);
  options.onProgress?.(100);
  return parsed;
}

/** Resolves whether an image `src` targets an authenticated Workspace attachment path. */
export function extractWorkspaceAttachmentPath(src: string, serviceOrigin: string): string | null {
  const trimmed = src.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/v1/workspaces/")) {
    const match = readWorkspaceAttachmentRoute(trimmed);
    return match?.mode === "get" ? trimmed : null;
  }
  try {
    const parsed = new URL(trimmed);
    if (serviceOrigin && parsed.origin === serviceOrigin) {
      const match = readWorkspaceAttachmentRoute(parsed.pathname);
      return match?.mode === "get" ? parsed.pathname : null;
    }
  } catch {
    // Not a valid absolute URL.
  }
  return null;
}

interface FetchWorkspaceAttachmentOptions {
  readonly serviceOrigin: string;
  readonly attachmentPath: string;
  readonly getToken: () => Promise<string>;
  readonly signal?: AbortSignal | undefined;
}

/** Fetches an attachment with the credential of the Account. */
export async function fetchWorkspaceAttachment(
  options: FetchWorkspaceAttachmentOptions,
): Promise<Blob> {
  const token = await options.getToken();
  const response = await fetch(`${options.serviceOrigin}${options.attachmentPath}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
    ...(options.signal !== undefined && { signal: options.signal }),
  });
  if (!response.ok) {
    throw new Error(`Attachment unavailable (${String(response.status)}).`);
  }
  return response.blob();
}

/** Fetches an authenticated Workspace attachment and returns a revocable browser Object URL. */
export async function fetchWorkspaceAttachmentObjectUrl(
  options: FetchWorkspaceAttachmentOptions,
): Promise<{ readonly objectUrl: string; readonly revoke: () => void }> {
  const blob = await fetchWorkspaceAttachment(options);
  const objectUrl = URL.createObjectURL(blob);
  return {
    objectUrl,
    revoke: () => URL.revokeObjectURL(objectUrl),
  };
}
