// Detached Document editor read/save flow for BaseCollabRoom (room.ts).
import { fromBase64UrlEncoded, toBase64UrlEncoded } from "lib0/buffer";
import * as Y from "yjs";

import { buildDocumentBlockUpdate, documentEditorMarkdown } from "./document-edit.ts";
import type { CollabAdmissionResult, CollabRoomIdentity } from "./room-support.ts";
import type { SaveDocumentEditInput, SaveDocumentEditResult } from "./schema.ts";
import { COLLAB_SCHEMA_VERSION, saveDocumentEditInputSchema } from "./schema.ts";
import type { CollabRoomStorage } from "./server.ts";

export interface DocumentEditHost {
  readonly document: Y.Doc;
  readonly collabStorage: CollabRoomStorage;
  isPurged(): boolean;
  resolveIdentity(): CollabRoomIdentity | null;
  admitMember(identity: CollabRoomIdentity, accountId: string): Promise<CollabAdmissionResult>;
  registerRoomWithWorkspace(identity: CollabRoomIdentity): Promise<void>;
  maxStateBytes(): number;
  now(): number;
  scheduleAlarm(now: number): Promise<void>;
  closePendingRevision(now: number): Promise<boolean>;
}

function documentEditScope(
  identity: CollabRoomIdentity,
  accountId: string,
  state: string,
): Uint8Array<ArrayBuffer> {
  return new Uint8Array(
    new TextEncoder().encode(
      JSON.stringify([identity.workspaceId, identity.roomId, accountId, state]),
    ),
  );
}

async function documentEditKey(host: DocumentEditHost): Promise<CryptoKey> {
  const raw = fromBase64UrlEncoded(host.collabStorage.documentEditKey());
  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

/** Returns the live detached editor base, including the opaque Yjs block anchors. */
export async function readDocumentEdit(
  host: DocumentEditHost,
  accountId: string,
): Promise<{ base: string; markdown: string } | null> {
  const identity = host.resolveIdentity();
  if (identity?.entityType !== "document") return null;
  const admission = await host.admitMember(identity, accountId);
  if (!admission.allowed || host.isPurged()) return null;
  await host.registerRoomWithWorkspace(identity);
  const currentAdmission = await host.admitMember(identity, accountId);
  if (!currentAdmission.allowed || host.isPurged()) return null;
  const state = toBase64UrlEncoded(Y.encodeStateAsUpdate(host.document));
  const markdown = documentEditorMarkdown(host.document);
  const signature = await crypto.subtle.sign(
    "HMAC",
    await documentEditKey(host),
    documentEditScope(identity, accountId, state),
  );
  return { base: `${state}.${toBase64UrlEncoded(new Uint8Array(signature))}`, markdown };
}

/** Checks and applies the detached edit without yielding between live comparison and append. */
export async function saveDocumentEdit(
  host: DocumentEditHost,
  accountId: string,
  input: SaveDocumentEditInput,
): Promise<SaveDocumentEditResult> {
  const parsed = saveDocumentEditInputSchema.safeParse(input);
  const invalid = {
    kind: "error",
    code: "invalid_edit",
    message: "Invalid or overly large Document edit.",
  } as const;
  if (!parsed.success) return invalid;
  const identity = host.resolveIdentity();
  const missing = {
    kind: "error",
    code: "not_found",
    message: "Document room not found.",
  } as const;
  if (identity?.entityType !== "document") return missing;
  const admitted = await host.admitMember(identity, accountId);
  if (!admitted.allowed || host.isPurged()) return missing;
  if (admitted.role === "guest")
    return { kind: "error", code: "read_only", message: "Guests have read-only access." };
  await host.registerRoomWithWorkspace(identity);
  const [state, signature] = parsed.data.base.split(".");
  if (
    !state ||
    !signature ||
    !(await crypto.subtle.verify(
      "HMAC",
      await documentEditKey(host),
      fromBase64UrlEncoded(signature),
      documentEditScope(identity, accountId, state),
    ))
  )
    return invalid;
  const admission = await host.admitMember(identity, accountId);
  if (!admission.allowed || host.isPurged()) return missing;
  if (admission.role === "guest") {
    return { kind: "error", code: "read_only", message: "Guests have read-only access." };
  }

  let result: ReturnType<typeof buildDocumentBlockUpdate>;
  try {
    const base = fromBase64UrlEncoded(state);
    if (base.byteLength > host.maxStateBytes()) return invalid;
    result = buildDocumentBlockUpdate(
      host.document,
      base,
      parsed.data.markdown,
      parsed.data.decisions,
    );
  } catch {
    return invalid;
  }
  if (result.kind === "conflict") return result;
  if (result.kind === "updated") {
    if (result.mergedBytes > host.maxStateBytes()) {
      return {
        kind: "error",
        code: "size_limit_exceeded",
        message: "Document exceeds the collaboration size limit.",
      };
    }
    const now = host.now();
    host.collabStorage.appendUpdate({
      update: result.update,
      actorAccountId: accountId,
      actorName: admission.displayName ?? null,
      now,
      schemaVersion: COLLAB_SCHEMA_VERSION,
    });
    Y.applyUpdate(host.document, result.update, "document-editor");
    void host.scheduleAlarm(now);
    // Detached editors have no socket close to mark the end of their edit.
    await host.closePendingRevision(now);
  }
  return { kind: "saved", markdown: documentEditorMarkdown(host.document) };
}
