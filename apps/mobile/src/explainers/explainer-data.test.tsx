import type { SelectionAnchor } from "@sigo/explainers/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, useEffect, type Ref } from "react";
import { createRoot } from "test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SheetPresenceProvider } from "../ui/infra/sheet-presence/SheetPresenceProvider.tsx";
import { Sheet } from "../ui/infra/sheet/Sheet.tsx";
import { useSheet } from "../ui/infra/sheet/useSheet.ts";
import { useMobileExplainerComments } from "./explainer-comments.ts";
import { useExplainerBody } from "./explainer-data.ts";
import { ExplainerDiscussion } from "./explainer-discussion.tsx";
import { useExplainerReaderAccount } from "./explainer-reader-account.ts";

const nativeScroll = vi.hoisted(() => ({}));

vi.mock("react-native", async () => {
  const { createElement, useImperativeHandle } = await import("react");
  return {
    Keyboard: { dismiss: vi.fn() },
    Platform: { OS: "android" },
    ScrollView: ({ ref, ...props }: Record<string, unknown> & { ref?: Ref<object> }) => {
      useImperativeHandle(ref, () => nativeScroll);
      return createElement("ScrollView", props);
    },
    Text: "Text",
    TextInput: "TextInput",
    View: "View",
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 24, left: 0, right: 0 }),
}));
vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ fgMuted: "gray" }),
}));
vi.mock("../ui/index.ts", async () => {
  const { SheetFooter } = await import("../ui/infra/sheet/SheetFooter.tsx");
  const { SheetScrollView } = await import("../ui/infra/sheet/SheetScrollView.tsx");
  return { Button: "Button", SheetFooter, SheetHeader: "SheetHeader", SheetScrollView };
});

const snapshots = vi.hoisted(() => ({
  read: vi.fn(),
  write: vi.fn(),
  remove: vi.fn(),
}));

const readBearer = vi.hoisted(() => vi.fn(async () => "session"));

vi.mock("../account/account-client.ts", () => ({ readBearer }));
vi.mock("../inbox/use-now.ts", () => ({ useNow: () => Date.now() }));
vi.mock("expo-crypto", async () => {
  const { createHash } = await import("node:crypto");
  return {
    randomUUID: () => crypto.randomUUID(),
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

describe("a link that names its Workspace by address", () => {
  const service = new URL("https://sigo.example");
  const link = { id: crypto.randomUUID(), address: "EdgeX" };
  const workspaceId = crypto.randomUUID();
  const body = {
    audience: "workspace",
    version: {
      entryId: link.id,
      workspaceId,
      projectId: null,
      title: "Plan",
      version: 1,
      updatedAt: 1,
      authorName: "Mei",
      html: "<p>Shared</p>",
      latestVersion: 1,
    },
  };
  const workspace = {
    id: workspaceId,
    address: "edgex",
    formerAddresses: [],
    name: "edgeX",
    key: "EDG",
    color: "tile-1",
    version: 1,
    role: "member",
    memberCount: 2,
    membersCanInvite: false,
    canInvite: false,
    createdAt: 1,
    updatedAt: 1,
  };

  async function open(offline = false) {
    const probe = await mountProbe(() => useExplainerBody(service, "account", link, offline));
    try {
      await settle(() => expect(probe.read()?.isPending).toBe(false));
      return probe.read()?.data;
    } finally {
      await probe.close();
    }
  }

  it("reads the Explainer there, and again offline", async () => {
    const saved = new Map<string, string>();
    snapshots.write.mockImplementation(async (_scope, topic, value) => {
      saved.set(topic, value);
    });
    snapshots.read.mockImplementation(async (_scope, topic) => saved.get(topic));
    readBearer.mockResolvedValue("session");
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      requests.push(url);
      return Response.json(
        url.includes("/resolve-address") ? { kind: "member", workspace } : body.version,
      );
    });
    const live = await open();
    expect(live).toMatchObject({ body, offline: false });
    expect(requests[0]).toBe("https://sigo.example/v1/workspaces/resolve-address?address=edgex");
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("Network request failed");
    });
    expect(await open()).toMatchObject({ body, offline: true });
    expect(await open(true)).toMatchObject({ body, offline: true });
  });

  it.each([{ kind: "missing" }, { kind: "request", workspaceId }])(
    "opens nothing when the address is $kind for this person",
    async (answer) => {
      readBearer.mockResolvedValue("session");
      snapshots.read.mockResolvedValue(workspaceId);
      vi.stubGlobal("fetch", async () => Response.json(answer));
      expect(await open()).toEqual({ offline: false });
      expect(snapshots.remove.mock.calls.map(([, topic]) => topic)).toEqual([
        `explainer:${JSON.stringify([workspaceId, link.id])}`,
        "workspace-address:edgex",
      ]);
    },
  );
});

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
          addressedInVersion: null,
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

it("puts the comment field and Post action in the keyboard-aware native sheet footer", async () => {
  const access = {
    service: new URL("https://sigo.example"),
    accountId: "account",
    bearerHash: "3f3af1ecebbd1410ab417ec0d27bbfcb5d340e177ae159b59fc8626c2dfd9175",
  };
  const target = { id: crypto.randomUUID(), workspaceId: crypto.randomUUID() };
  const anchor: SelectionAnchor = {
    kind: "text",
    path: "p",
    start: 0,
    end: 4,
    quote: "Text",
    prefix: "",
    suffix: "",
    uniqueAtCapture: true,
  };
  const posted: unknown[] = [];
  let controller: ReturnType<typeof useSheet<void>> | undefined;
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (init.method === "GET") return Response.json({ items: [] });
    posted.push(JSON.parse(String(init.body)));
    return new Response(null, { status: 204 });
  });

  function Discussion() {
    const sheet = useSheet();
    useEffect(() => {
      controller = sheet;
    }, [sheet]);
    const comments = useMobileExplainerComments(access, target);
    return (
      <Sheet controller={sheet} size="large">
        <ExplainerDiscussion
          subject={{ tab: "comments", anchor }}
          comments={comments}
          computers={[]}
          version={2}
          workspace="Payments"
          onRetarget={() => undefined}
        />
      </Sheet>
    );
  }

  const root = createRoot();
  const client = createTestQueryClient();
  const scroll = () => root.container.queryAll((node) => node.type === "ScrollView")[0];
  const footer = () => root.container.queryAll((node) => node.type === "TrueSheetFooter")[0];
  const post = () =>
    footer()?.queryAll((node) => node.props.accessibilityLabel === "Post comment")[0];
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <SheetPresenceProvider>
            <Discussion />
          </SheetPresenceProvider>
        </QueryClientProvider>,
      ),
    );
    expect(footer()).toBeUndefined();
    if (!controller) throw new Error("Missing discussion sheet");
    await act(async () => {
      void controller?.present();
    });
    expect(footer()?.props).toMatchObject({ position: "absolute", avoidKeyboard: true });
    const sheet = root.container.queryAll((node) => node.type === "TrueSheet")[0];
    expect(sheet?.props.scrollableRef?.current).toBe(nativeScroll);
    expect(scroll()?.props.keyboardShouldPersistTaps).toBe("handled");
    const change = footer()?.queryAll((node) => node.props.accessibilityLabel === "Your comment")[0]
      ?.props.onChangeText;
    if (typeof change !== "function") throw new Error("Missing footer comment field");
    expect(post()?.props.disabled).toBe(true);
    await act(async () => change("  Visible draft  "));
    expect(post()?.props.disabled).toBe(false);
    const press = post()?.props.onPress;
    if (typeof press !== "function") throw new Error("Missing footer Post action");
    await act(async () => press());
    await settle(() => expect(footer()).toBeUndefined());
    expect(posted).toEqual([
      { kind: "create", id: expect.any(String), version: 2, anchor, text: "Visible draft" },
    ]);
  } finally {
    await act(async () => root.unmount());
    client.clear();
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
