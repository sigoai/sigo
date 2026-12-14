// Tracks in-flight `documents.create` mutations so `DocumentEditor` waits for server row creation
// before opening the `CollabRoom` WebSocket (avoiding initial 404 reconnect backoff while keeping
// local Yjs editing immediate).

const pendingCreates = new Map<string, Promise<void>>();
const autoFocusTitleIds = new Set<string>();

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

/** Marks a newly created Document so `WorkspaceDocumentsView` focuses its title input on open. */
export function markDocumentAutoFocusTitle(documentId: string): void {
  autoFocusTitleIds.add(documentId);
}

export function shouldAutoFocusDocumentTitle(documentId: string): boolean {
  return autoFocusTitleIds.has(documentId);
}

export function clearDocumentAutoFocusTitle(documentId: string): void {
  autoFocusTitleIds.delete(documentId);
}
