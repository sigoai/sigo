// Tracks in-flight `documents.create` mutations so `DocumentEditor` waits for server row creation
// before opening the `CollabRoom` WebSocket (avoiding initial 404 reconnect backoff while keeping
// local Yjs editing immediate).

const pendingCreates = new Map<string, Promise<void>>();

export function trackPendingDocumentCreate(documentId: string, mutation: Promise<unknown>): void {
  const settled = mutation.then(
    () => undefined,
    () => undefined,
  );
  pendingCreates.set(documentId, settled);
  void settled.finally(() => {
    if (pendingCreates.get(documentId) === settled) {
      pendingCreates.delete(documentId);
    }
  });
}

export function getPendingDocumentCreate(documentId: string): Promise<void> | undefined {
  return pendingCreates.get(documentId);
}
