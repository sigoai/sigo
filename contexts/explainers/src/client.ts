import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/websocket";
import type { ContractRouterClient } from "@orpc/contract";
import {
  defineSyncCollection,
  openSyncSession,
  parseSyncStreamEvent,
  syncEventSchema,
  type OpenSyncSessionOptions,
  type SyncCollectionDescriptor,
  type SyncConnectWebSocket,
  type SyncSession,
  type SyncWebSocket,
} from "@sigo/sync-client";

import {
  EXPLAINER_COLLECTION,
  EXPLAINER_FOLLOW_UP_INBOX_COLLECTION,
  EXPLAINER_PUBLIC_REQUEST_COLLECTION,
  explainerFollowUpInboxItemSchema,
  explainerPublicRequestSchema,
  type ExplainerFollowUpInboxItem,
  type ExplainerPublicRequest,
  EXPLAINER_SYNC_PATH,
  EXPLAINER_SYNC_PROTOCOL,
  explainerSummarySchema,
  type ExplainerSummary,
} from "./contract.ts";
import type { ExplainerSyncContract } from "./sync-contract.ts";

export const explainerCollection: SyncCollectionDescriptor<ExplainerSummary> = defineSyncCollection(
  {
    name: EXPLAINER_COLLECTION,
    schema: explainerSummarySchema,
    getKey: ({ id }) => id,
  },
);

export const explainerPublicRequestCollection: SyncCollectionDescriptor<ExplainerPublicRequest> =
  defineSyncCollection({
    name: EXPLAINER_PUBLIC_REQUEST_COLLECTION,
    schema: explainerPublicRequestSchema,
    getKey: ({ id }) => id,
  });

export const explainerFollowUpInboxCollection: SyncCollectionDescriptor<ExplainerFollowUpInboxItem> =
  defineSyncCollection({
    name: EXPLAINER_FOLLOW_UP_INBOX_COLLECTION,
    schema: explainerFollowUpInboxItemSchema,
    getKey: ({ followUpId }) => followUpId,
  });

function connectBrowserSocket(url: string, protocols: readonly string[]): Promise<SyncWebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, [...protocols]);
    const failed = () => reject(new Error("Could not connect to Explainers"));
    socket.addEventListener("error", failed, { once: true });
    socket.addEventListener(
      "open",
      () => {
        socket.removeEventListener("error", failed);
        resolve(socket);
      },
      { once: true },
    );
  });
}

function encodeCredential(token: string): string {
  const bytes = new TextEncoder().encode(token);
  const base64 = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
  return "b64u." + base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const EXPLAINER_EVENT_TYPES: ReadonlySet<string> = new Set(
  syncEventSchema.options.map((event) => event.shape.type.value),
);

export interface OpenExplainerSyncOptions extends Pick<
  OpenSyncSessionOptions,
  "indexedDB" | "broadcastChannel" | "autoReconnect" | "onAccessRevoked" | "onProtocolError"
> {
  serviceOrigin: string;
  accountId: string;
  getToken: () => Promise<string>;
  connectWebSocket?: SyncConnectWebSocket | undefined;
  checkAccess?: (() => Promise<boolean | undefined>) | undefined;
}

async function unsupported(): Promise<never> {
  throw new Error("Explainer sync only replicates list metadata");
}

export function openExplainerSyncSession(options: OpenExplainerSyncOptions): SyncSession {
  const { serviceOrigin, accountId, getToken, connectWebSocket = connectBrowserSocket } = options;
  const readOnly = { mutate: unsupported, query: unsupported };
  return openSyncSession({
    ...options,
    scope: { serviceOrigin, accountId, kind: "account", id: "explainers" },
    collections: [
      explainerCollection,
      explainerPublicRequestCollection,
      explainerFollowUpInboxCollection,
    ],
    transport: {
      async connect() {
        const token = await getToken();
        const url = new URL(EXPLAINER_SYNC_PATH, serviceOrigin);
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        const socket = await connectWebSocket(
          url.href,
          [EXPLAINER_SYNC_PROTOCOL, encodeCredential(token)],
          { Authorization: `Bearer ${token}` },
        );
        const rpc: ContractRouterClient<ExplainerSyncContract> = createORPCClient(
          new RPCLink({ websocket: socket }),
        );
        return { socket, client: { ...readOnly, sync: (input) => rpc.sync(input) } };
      },
      createHttpClient: () => readOnly,
      decodeEvent: (raw) => parseSyncStreamEvent(syncEventSchema, EXPLAINER_EVENT_TYPES, raw),
      readRevokedCloseReason: (event) =>
        event instanceof CloseEvent && event.code === 4403 ? "explainer_access_revoked" : undefined,
      async probeRevocation() {
        return (await options.checkAccess?.()) === false ? "explainer_access_revoked" : undefined;
      },
    },
  });
}

export {
  eraseExplainerBodies,
  readExplainerBody,
  retainExplainerBodies,
  updateCachedSourceComparison,
  writeExplainerBody,
  type ExplainerCacheScope,
} from "./body-cache.ts";
export {
  comparedExplainerDocument,
  explainerExternalLink,
  staticExplainerDocument,
} from "./reader-document.ts";
export { captureAnchor, locateSelectionAnchor, resolveAnchor } from "./selection-anchor.ts";

export {
  mobileExplainerDocument,
  mobileExplainerReviewDocument,
} from "./mobile-reader-document.ts";
export { EXPLAINER_READER_HASH } from "./reader-bridge.ts";
