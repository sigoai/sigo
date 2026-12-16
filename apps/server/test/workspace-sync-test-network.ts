import type {
  WorkspaceSyncConnectWebSocket,
  WorkspaceSyncWebSocket,
} from "@sigo/workspaces/client";

import type { TestService } from "./service.ts";

interface NetworkController {
  readonly connectWebSocket: WorkspaceSyncConnectWebSocket;
  readonly fetch: typeof globalThis.fetch;
  readonly sentMutationCounts: Map<string, number>;
  setOnline(online: boolean): void;
  dropNextAck(mutationId?: string): void;
}

export function createControllableMiniflareNetwork(service: TestService): NetworkController {
  let online = true;
  let dropNextMutationAck = false;
  const droppedMutations = new Set<string>();
  const openSockets = new Set<() => void>();
  const sentMutationCounts = new Map<string, number>();

  const connectWebSocket: WorkspaceSyncConnectWebSocket = async (wsUrl, protocols, headers) => {
    if (!online) {
      throw new Error("Network offline");
    }
    const parsed = new URL(wsUrl);
    const response = await service.dispatchApi(`${parsed.pathname}${parsed.search}`, {
      headers: {
        Upgrade: "websocket",
        "Sec-WebSocket-Protocol": protocols.join(", "),
        ...headers,
      },
    });
    if (response.status !== 101 || !response.webSocket) {
      throw new Error(`WebSocket upgrade failed with status ${String(response.status)}`);
    }
    const raw = response.webSocket;
    raw.accept();
    let open = true;
    let dropIncomingAck = false;
    const closeListeners = new Set<(event: unknown) => void>();

    const fireLocalClose = (code: number, reason: string) => {
      const event = { code, reason };
      const snapshot = Array.from(closeListeners);
      for (const fn of snapshot) fn(event);
    };

    const closeLocal = () => {
      if (!open) return;
      open = false;
      openSockets.delete(closeLocal);
      try {
        raw.close(4000, "offline");
      } catch {
        // Ignore if already closing.
      }
      queueMicrotask(() => fireLocalClose(4000, "offline"));
    };
    openSockets.add(closeLocal);
    raw.addEventListener("close", (event) => {
      if (!open) return;
      open = false;
      openSockets.delete(closeLocal);
      const snapshot = Array.from(closeListeners);
      for (const fn of snapshot) fn(event);
    });

    const addEventListener: WorkspaceSyncWebSocket["addEventListener"] = (
      type,
      listener,
      listenerOptions,
    ) => {
      if (!listener) return;
      const invoke = (event: unknown) => {
        if (type === "message" && dropIncomingAck) {
          const data =
            typeof event === "object" && event !== null ? Reflect.get(event, "data") : "";
          if (typeof data === "string" && data.includes('"deduplicated"')) {
            // Drop the first ack frame after the server committed, then close the socket so client retries.
            dropIncomingAck = false;
            closeLocal();
            return;
          }
        }
        if (typeof listener === "function") Reflect.apply(listener, null, [event]);
        else Reflect.apply(listener.handleEvent, listener, [event]);
      };
      if (type === "message") {
        raw.addEventListener("message", invoke, listenerOptions);
      } else if (type === "close") {
        closeListeners.add(invoke);
      } else if (type === "error") {
        raw.addEventListener("error", invoke, listenerOptions);
      }
    };

    return {
      get readyState() {
        return open ? 1 : 3;
      },
      send(data) {
        if (typeof data === "string") {
          const match = /"mutationId"\s*:\s*"([^"]+)"/.exec(data);
          const mutId = match?.[1];
          if (mutId) {
            sentMutationCounts.set(mutId, (sentMutationCounts.get(mutId) ?? 0) + 1);
            if (droppedMutations.delete(mutId) || dropNextMutationAck) {
              dropNextMutationAck = false;
              dropIncomingAck = true;
            }
          }
          raw.send(data);
        } else if (data instanceof ArrayBuffer) {
          raw.send(data);
        } else if (ArrayBuffer.isView(data)) {
          const copy = new Uint8Array(data.byteLength);
          copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
          raw.send(copy);
        }
      },
      close(code, reason) {
        open = false;
        openSockets.delete(closeLocal);
        raw.close(code, reason);
      },
      addEventListener,
      removeEventListener() {
        // Test adapter relies on socket close to release listeners.
      },
    };
  };

  const fetchImpl: typeof globalThis.fetch = async (input, init) => {
    if (!online) {
      throw new TypeError("Failed to fetch: offline");
    }
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    const headers: Record<string, string> = {};
    req.headers.forEach((value, key) => {
      headers[key] = value;
    });
    const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.text();
    return service.fetch(`${url.pathname}${url.search}`, {
      method: req.method,
      headers,
      ...(body !== undefined && { body }),
    });
  };

  return {
    connectWebSocket,
    fetch: fetchImpl,
    sentMutationCounts,
    setOnline(next: boolean) {
      online = next;
      if (!next) {
        const snapshot = Array.from(openSockets);
        for (const closeFn of snapshot) closeFn();
      }
    },
    dropNextAck(mutationId) {
      if (mutationId) droppedMutations.add(mutationId);
      else dropNextMutationAck = true;
    },
  };
}
