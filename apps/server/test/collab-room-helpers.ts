import type { CollabConnectWebSocket, CollabWebSocket } from "@sigo/collab/client";
import {
  defineWorkspaceCollection,
  type WorkspaceSyncConnectWebSocket,
  type WorkspaceSyncWebSocket,
} from "@sigo/workspaces/client";
import { expect } from "vitest";
import { z } from "zod";

import type { TestService } from "./service.ts";

// Miniflare transport adapters, fixture helpers, and the throwaway sync collection for the CollabRoom tests.

const testTaskRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  descriptionMarkdown: z.string(),
});
export const testTasksCollection = defineWorkspaceCollection({
  name: "collab_test_tasks",
  schema: testTaskRowSchema,
  getKey: (item) => item.id,
});

export function createMiniflareCollabConnector(
  service: TestService,
  options?: { readonly origin?: string; readonly useSubprotocolOnly?: boolean },
): CollabConnectWebSocket {
  return async (wsUrl, protocols, headers) => {
    const parsed = new URL(wsUrl);
    const requestHeaders: Record<string, string> = {
      Upgrade: "websocket",
      ...(options?.origin !== undefined && { Origin: options.origin }),
      ...(options?.useSubprotocolOnly
        ? { "Sec-WebSocket-Protocol": protocols.join(", ") }
        : {
            "Sec-WebSocket-Protocol": protocols.join(", "),
            ...headers,
          }),
    };
    const response = await service.dispatchApi(`${parsed.pathname}${parsed.search}`, {
      headers: requestHeaders,
    });
    if (response.status !== 101 || !response.webSocket) {
      throw new Error(`CollabRoom upgrade failed with status ${String(response.status)}`);
    }
    const raw = response.webSocket;
    raw.accept();
    let open = true;
    raw.addEventListener("close", () => {
      open = false;
    });
    const adapted: CollabWebSocket = {
      get readyState() {
        return open ? 1 : 3;
      },
      send(data) {
        if (typeof data === "string") {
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
        raw.close(code, reason);
      },
      addEventListener(type, listener) {
        if (type === "message") {
          raw.addEventListener("message", (event) => listener({ data: event.data }));
        } else if (type === "close") {
          raw.addEventListener("close", (event) =>
            listener({ code: event.code, reason: event.reason }),
          );
        } else if (type === "error") {
          raw.addEventListener("error", () => listener({}));
        }
      },
    };
    return adapted;
  };
}

export function createMiniflareSyncConnector(service: TestService): WorkspaceSyncConnectWebSocket {
  return async (wsUrl, protocols, headers) => {
    const parsed = new URL(wsUrl);
    const response = await service.dispatchApi(`${parsed.pathname}${parsed.search}`, {
      headers: {
        Upgrade: "websocket",
        "Sec-WebSocket-Protocol": protocols.join(", "),
        ...headers,
      },
    });
    if (response.status !== 101 || !response.webSocket) {
      throw new Error(`Sync upgrade failed with status ${String(response.status)}`);
    }
    const raw = response.webSocket;
    raw.accept();
    let open = true;
    raw.addEventListener("close", () => {
      open = false;
    });
    const adapted: WorkspaceSyncWebSocket = {
      get readyState() {
        return open ? 1 : 3;
      },
      send(data) {
        if (typeof data === "string" || data instanceof ArrayBuffer) raw.send(data);
        else if (ArrayBuffer.isView(data)) {
          const copy = new Uint8Array(data.byteLength);
          copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
          raw.send(copy);
        }
      },
      close(code, reason) {
        open = false;
        raw.close(code, reason);
      },
      addEventListener(type, listener, listenerOptions) {
        if (!listener) return;
        const invoke = (event: unknown) => {
          if (typeof listener === "function") Reflect.apply(listener, null, [event]);
          else Reflect.apply(listener.handleEvent, listener, [event]);
        };
        if (type === "message") raw.addEventListener("message", invoke, listenerOptions);
        else if (type === "close") raw.addEventListener("close", invoke, listenerOptions);
        else if (type === "error") raw.addEventListener("error", invoke, listenerOptions);
      },
      removeEventListener() {
        // Test adapter releases listeners on close.
      },
    };
    return adapted;
  };
}

export function createMiniflareFetch(service: TestService): typeof globalThis.fetch {
  return async (input, init) => {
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
}

export async function createWorkspaceViaApi(
  service: TestService,
  token: string,
  input: { name: string; key: string },
) {
  const response = await service.fetch("/v1/workspaces", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      name: input.name,
      key: input.key,
      address: input.key.toLowerCase(),
      color: "tile-1",
    }),
  });
  expect(response.status).toBe(201);
  return z.object({ id: z.string(), key: z.string() }).parse(await response.json());
}

export async function joinMemberViaInviteLink(
  service: TestService,
  ownerToken: string,
  memberToken: string,
  workspaceId: string,
  role: "member" | "guest" = "member",
) {
  // Disable first if previously enabled so re-enabling issues a fresh raw token with the requested role.
  await service.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${ownerToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ enabled: false, role, expires: "7d" }),
  });
  const setLink = await service.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${ownerToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ enabled: true, role, expires: "7d" }),
  });
  expect(setLink.status).toBe(200);
  const { token } = z.object({ token: z.string() }).parse(await setLink.json());

  const join = await service.fetch("/v1/workspaces/invite-link/join", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${memberToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ token }),
  });
  expect(join.status).toBe(200);
}

export async function roomHasStoredState(
  service: TestService,
  workspaceId: string,
  roomId: string,
): Promise<boolean> {
  const res = await service.fetch(
    `/__test/room-has-state?workspaceId=${encodeURIComponent(workspaceId)}&roomId=${encodeURIComponent(roomId)}`,
  );
  expect(res.status).toBe(200);
  return z.object({ hasState: z.boolean() }).parse(await res.json()).hasState;
}
