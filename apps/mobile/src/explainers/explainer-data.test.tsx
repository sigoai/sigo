import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useMobileExplainerComments } from "./explainer-comments.ts";
import { useExplainerBody } from "./explainer-data.ts";
import { useExplainerReaderAccount } from "./explainer-reader-account.ts";

const snapshots = vi.hoisted(() => ({
  read: vi.fn(),
  write: vi.fn(),
  remove: vi.fn(),
}));

const readBearer = vi.hoisted(() => vi.fn(async () => "session"));

vi.mock("../account/account-client.ts", () => ({ readBearer }));
vi.mock("../inbox/inbox-screen.tsx", () => ({ useNow: () => Date.now() }));
vi.mock("expo-crypto", async () => {
  const { createHash } = await import("node:crypto");
  return {
    CryptoDigestAlgorithm: { SHA256: "SHA-256" },
    digestStringAsync: async (_algorithm: string, value: string) =>
      createHash("sha256").update(value).digest("hex"),
  };
});
vi.mock("../security/access-scopes.ts", async () => {
  const { createAccessScopeCoordinator } = await import("@sigo/state/react");
  return {
    mobileAccess: createAccessScopeCoordinator(async () => undefined),
    clearMobileService: async () => undefined,
  };
});
vi.mock("../storage/offline-snapshot-db.ts", () => ({
  readMobileOfflineSnapshot: snapshots.read,
  writeMobileOfflineSnapshot: snapshots.write,
  deleteMobileOfflineSnapshot: snapshots.remove,
}));

beforeEach(() => {
  snapshots.write.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

async function mountProbe<T>(useData: () => T) {
  let observed: T | undefined;
  function Probe() {
    observed = useData();
    return null;
  }
  const client = createTestQueryClient();
  const root = createRoot();
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client }, createElement(Probe)));
  });
  return {
    read: () => observed,
    async close() {
      await act(async () => root.unmount());
      client.clear();
    },
  };
}

async function settle(assertion: () => void) {
  await vi.waitFor(async () => {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    assertion();
  });
}

it.each([
  [503, "STORAGE_UNAVAILABLE"],
  [503, "COPY_PENDING"],
  [404, "NOT_FOUND"],
  [403, "FORBIDDEN"],
])(
  "treats %s %s according to current access when opening a Workspace Explainer",
  async (status, code) => {
    const service = new URL("https://sigo.example");
    const target = { id: crypto.randomUUID(), workspaceId: crypto.randomUUID() };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ code }, { status })));
    const probe = await mountProbe(() => useExplainerBody(service, "account", target));
    try {
      await settle(() => expect(probe.read()?.isPending).toBe(false));
      const query = probe.read();
      const removed =
        status === 503
          ? []
          : [
              [
                {
                  origin: service.origin,
                  accountId: "account",
                  environmentId: "@account:explainers",
                },
                `explainer:${JSON.stringify([target.workspaceId, target.id])}`,
              ],
            ];
      expect(query?.isError).toBe(status === 503);
      expect(query?.data).toEqual(status === 503 ? undefined : { body: undefined, offline: false });
      expect(snapshots.remove.mock.calls).toEqual(removed);
      expect(snapshots.read).not.toHaveBeenCalled();
    } finally {
      await probe.close();
    }
  },
);

it.each([
  {
    situation: "network failure",
    bearer: "session",
    expiresIn: 60_000,
    status: undefined,
    opens: true,
  },
  {
    situation: "different session",
    bearer: "replacement",
    expiresIn: 60_000,
    status: undefined,
    opens: false,
  },
  {
    situation: "expired session",
    bearer: "session",
    expiresIn: -60_000,
    status: undefined,
    opens: false,
  },
  {
    situation: "rejected session",
    bearer: "session",
    expiresIn: 60_000,
    status: 401,
    opens: false,
  },
])(
  "guards saved reading on a cold start after $situation",
  async ({ bearer, expiresIn, status, opens }) => {
    const service = new URL("https://sigo.example");
    const target = { id: crypto.randomUUID() };
    const body = {
      audience: "owner",
      version: {
        id: target.id,
        title: "Saved Explainer",
        version: 1,
        bytes: 12,
        publishedAt: 1,
        html: "<p>Saved</p>",
        sourceNote: "Based on the source.",
      },
    };
    readBearer.mockResolvedValue(bearer);
    snapshots.read.mockImplementation(async (_scope, topic) =>
      topic === "explainer-reader-account"
        ? JSON.stringify({
            accountId: "account",
            bearerHash: "3f3af1ecebbd1410ab417ec0d27bbfcb5d340e177ae159b59fc8626c2dfd9175",
            expiresAt: Date.now() + expiresIn,
          })
        : JSON.stringify(body),
    );
    const fetch = vi.fn(async () => {
      if (status) return new Response(null, { status });
      throw new TypeError("Network request failed");
    });
    vi.stubGlobal("fetch", fetch);
    const probe = await mountProbe(() => {
      const account = useExplainerReaderAccount(service);
      return {
        account,
        reader: useExplainerBody(service, account.accountId, target, account.offline),
      };
    });
    try {
      await settle(() => {
        expect(probe.read()?.account.loading).toBe(false);
        expect(probe.read()?.reader.data?.body).toEqual(opens ? body : undefined);
      });
      expect(probe.read()?.account.accountId).toBe(opens ? "account" : undefined);
      expect(probe.read()?.account.offline).toBe(opens);
      expect(fetch).toHaveBeenCalledExactlyOnceWith(
        "https://sigo.example/api/auth/get-session",
        expect.objectContaining({ headers: { Authorization: `Bearer ${bearer}` } }),
      );
      expect(snapshots.remove.mock.calls.map(([, topic]) => topic)).toEqual(
        status === 401 ? ["explainer-reader-account"] : [],
      );
    } finally {
      await probe.close();
    }
  },
);

it("reads shared discussion through the Workspace comments endpoint", async () => {
  const service = new URL("https://sigo.example");
  const target = { id: crypto.randomUUID(), workspaceId: crypto.randomUUID() };
  const fetch = vi.fn(async () =>
    Response.json({
      items: [
        {
          id: crypto.randomUUID(),
          version: 1,
          anchor: {
            kind: "text",
            path: "p",
            start: 0,
            end: 4,
            quote: "Text",
            prefix: "",
            suffix: "",
            uniqueAtCapture: true,
          },
          resolvedAt: null,
          canResolve: false,
          messages: [],
        },
      ],
    }),
  );
  vi.stubGlobal("fetch", fetch);
  const probe = await mountProbe(() =>
    useMobileExplainerComments(
      {
        service,
        accountId: "account",
        bearerHash: "3f3af1ecebbd1410ab417ec0d27bbfcb5d340e177ae159b59fc8626c2dfd9175",
      },
      target,
    ),
  );
  try {
    await settle(() => expect(probe.read()?.list.data).toHaveLength(1));
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `https://sigo.example/v1/explainers/shared/${target.workspaceId}/${target.id}/comments`,
      expect.objectContaining({ method: "GET" }),
    );
  } finally {
    await probe.close();
  }
});

it("records the reader locator after verifying the session and Explainer availability", async () => {
  const service = new URL("https://sigo.example");
  const expiresAt = Date.now() + 60_000;
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        user: { id: "account", name: "Reader", email: "reader@example.com" },
        session: { expiresAt },
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);
  const probe = await mountProbe(() => useExplainerReaderAccount(service));
  try {
    await settle(() => expect(probe.read()?.loading).toBe(false));
    expect(probe.read()?.offline).toBe(false);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "https://sigo.example/api/auth/get-session",
      "https://sigo.example/v1/explainers/availability",
    ]);
    expect(probe.read()?.accountId).toBe("account");
    expect(snapshots.write).toHaveBeenCalledExactlyOnceWith(
      { origin: service.origin, accountId: "", environmentId: "@account:explainers" },
      "explainer-reader-account",
      JSON.stringify({
        accountId: "account",
        expiresAt,
        bearerHash: "3f3af1ecebbd1410ab417ec0d27bbfcb5d340e177ae159b59fc8626c2dfd9175",
      }),
    );
  } finally {
    await probe.close();
  }
});
