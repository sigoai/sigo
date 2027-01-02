import {
  TASK_SYNC_COLLECTIONS,
  createTaskOptimistically,
  type CreateTaskOptimisticallyInput,
} from "@sigo/tasks/client";
import {
  openWorkspaceSyncSession,
  type WorkspaceSyncConnectWebSocket,
  type WorkspaceSyncWebSocket,
} from "@sigo/workspaces/client";
import { expect } from "vitest";
import { z } from "zod";

import type { TestService } from "./service.ts";

// Miniflare transport adapters and Workspace fixture helpers for the Task API test files.

export function createMiniflareConnector(service: TestService): WorkspaceSyncConnectWebSocket {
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
      throw new Error(`WebSocket upgrade failed with status ${String(response.status)}`);
    }
    const raw = response.webSocket;
    raw.accept();
    let open = true;
    raw.addEventListener("close", () => {
      open = false;
    });
    const addEventListener: WorkspaceSyncWebSocket["addEventListener"] = (
      type,
      listener,
      listenerOptions,
    ) => {
      if (!listener) return;
      const invoke = (event: unknown) => {
        if (typeof listener === "function") Reflect.apply(listener, null, [event]);
        else Reflect.apply(listener.handleEvent, listener, [event]);
      };
      if (type === "message" || type === "close" || type === "error") {
        raw.addEventListener(type, invoke, listenerOptions);
      }
    };
    return {
      get readyState() {
        return open ? 1 : 3;
      },
      send(data) {
        if (typeof data === "string" || data instanceof ArrayBuffer) {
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
      addEventListener,
      removeEventListener() {
        // Test adapter relies on socket close to release listeners.
      },
    };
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

export const workspaceResponseSchema = z.object({
  id: z.string(),
  name: z.string(),
  key: z.string(),
  color: z.string(),
  version: z.number().int(),
});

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
  return workspaceResponseSchema.parse(await response.json());
}

export async function joinMemberViaInviteLink(
  service: TestService,
  ownerToken: string,
  memberToken: string,
  workspaceId: string,
  role: "member" | "guest" = "member",
) {
  const setLink = await service.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${ownerToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ enabled: true, role, expires: "7d" }),
  });
  expect(setLink.status).toBe(200);
  const initialBody = z.object({ token: z.string().optional() }).parse(await setLink.json());
  let token = initialBody.token;
  if (!token) {
    const resetLink = await service.fetch(`/v1/workspaces/${workspaceId}/invite-link/reset`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    if (resetLink.status !== 200) {
      throw new Error(`Failed to reset invite link (${String(resetLink.status)})`);
    }
    token = z.object({ token: z.string() }).parse(await resetLink.json()).token;
  }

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

/** Account transport for the search client: adds the Account Bearer and dispatches into Miniflare. */
export function accountFetch(
  service: TestService,
  token: string,
): (request: Request) => Promise<Response> {
  const dispatch = createMiniflareFetch(service);
  return (request) => {
    const headers = new Headers(request.headers);
    headers.set("Authorization", `Bearer ${token}`);
    return dispatch(new Request(request, { headers }));
  };
}

export async function withTasks(
  service: TestService,
  token: string,
  workspaceId: string,
  inputs: readonly (string | CreateTaskOptimisticallyInput)[],
) {
  const session = openWorkspaceSyncSession({
    workspaceId,
    serviceOrigin: service.origin.origin,
    getToken: () => token,
    collections: TASK_SYNC_COLLECTIONS,
    connectWebSocket: createMiniflareConnector(service),
    fetch: createMiniflareFetch(service),
  });
  try {
    await session.ready;
    const created = [];
    for (const input of inputs) {
      created.push(
        await createTaskOptimistically(
          session,
          typeof input === "string" ? { title: input } : input,
        ).confirmed,
      );
    }
    return created;
  } finally {
    session.close();
  }
}
