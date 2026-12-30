// Order-independent state-vector and DeleteSet comparison helpers for incremental offline sync (SIGO-800).
import { toBase64UrlEncoded } from "lib0/buffer";
import * as Y from "yjs";

/**
 * Returns whether `serverDoc` has any structs whose clock exceeds `clientStateVector`.
 */
export function hasMissingServerStructs(serverDoc: Y.Doc, clientStateVector: Uint8Array): boolean {
  const serverSV = Y.decodeStateVector(Y.encodeStateVector(serverDoc));
  const clientSV = Y.decodeStateVector(clientStateVector);
  for (const [clientId, serverClock] of serverSV) {
    if ((clientSV.get(clientId) ?? 0) < serverClock) {
      return true;
    }
  }
  return false;
}

/**
 * Computes a deterministic, update-order-independent SHA-256 digest of a `Y.Doc`'s DeleteSet.
 * Used alongside `stateVector` so unchanged documents with tombstones return `up_to_date` while
 * remote delete-only edits still trigger an incremental `delta`.
 */
export async function computeDeleteSetDigest(doc: Y.Doc): Promise<string> {
  const dsOnlyUpdate = Y.encodeStateAsUpdate(doc, Y.encodeStateVector(doc));
  const { ds } = Y.decodeUpdate(dsOnlyUpdate);
  const clientIds = [...ds.clients.keys()].sort((a, b) => a - b);
  const parts: string[] = [];
  for (const clientId of clientIds) {
    const items = ds.clients.get(clientId);
    if (!items || items.length === 0) continue;
    const sorted = [...items].sort((a, b) => a.clock - b.clock || a.len - b.len);
    parts.push(
      `${String(clientId)}:${sorted.map((i) => `${String(i.clock)}+${String(i.len)}`).join(",")}`,
    );
  }
  const encoded = new TextEncoder().encode(parts.join(";"));
  const hash = await crypto.subtle.digest("SHA-256", encoded);
  return toBase64UrlEncoded(new Uint8Array(hash));
}

export async function collabStateDigest(state: Uint8Array): Promise<string> {
  return toBase64UrlEncoded(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(state))),
  );
}
