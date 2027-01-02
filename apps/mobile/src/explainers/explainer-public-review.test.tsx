import { createHash } from "node:crypto";

import { MOBILE_APP_ORIGIN } from "@sigo/accounts/contract";
import { explainerSharePath } from "@sigo/explainers/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { afterEach, expect, it, vi } from "vitest";

import { MobileExplainerPublicReview } from "./explainer-public-review.tsx";
import { ExplainerShareSheet } from "./explainer-share-sheet.tsx";
import {
  useMobileExplainerShare,
  useMobilePublicLink,
  useMobileShareWorkspaces,
} from "./explainer-sharing.ts";

const bearer = vi.hoisted(() => "fixture-mobile-session");
vi.mock("../account/account-client.ts", () => ({ readBearer: async () => bearer }));
vi.mock("../inbox/use-now.ts", () => ({ useNow: () => 1 }));
vi.mock("../storage/offline-snapshot-db.ts", () => ({}));
vi.mock("../security/access-scopes.ts", async () => {
  const { createAccessScopeCoordinator } = await import("@sigo/state/react");
  return { mobileAccess: createAccessScopeCoordinator(async () => undefined) };
});
vi.mock("../page-header/page-header-slot.tsx", () => ({ PageHeaderDeclaration: () => null }));
vi.mock("./native-explainer-reader.tsx", () => ({
  NativeExplainerReader: "NativeExplainerReader",
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("react-native", () => ({
  ScrollView: "ScrollView",
  StyleSheet: { create: (style: unknown) => style },
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  useWindowDimensions: () => ({ height: 844, fontScale: 1 }),
}));
vi.mock("../ui/index.ts", async () => {
  const { createElement } = await import("react");
  const host =
    (name: string) =>
    ({ children, ...props }: { children?: string | undefined }) =>
      createElement(name, props, children);
  return {
    Button: host("Button"),
    Toggle: host("Toggle"),
    LoadingPanel: host("LoadingPanel"),
    SheetHeader: host("SheetHeader"),
    SheetScrollView: host("SheetScrollView"),
  };
});

afterEach(() => vi.unstubAllGlobals());

const id = "ac293d62-34dd-41b9-b4d0-ff280d642019";
const token = "1a637087-bfbf-44be-a4b4-0d9f63982e79";
const access = {
  service: new URL("https://service.example"),
  accountId: "fixture-owner",
  bearerHash: createHash("sha256").update(bearer).digest("hex"),
};

it.each([true, false])("uses the reviewed immutable version with blocked=%s", async (blocked) => {
  const posted: unknown[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    expect(new Headers(init.headers).get("Origin")).toBe(MOBILE_APP_ORIGIN);
    if (init.method === "GET")
      return Response.json({ origin: "https://pages.example", latest: 3, link: null });
    const payload: unknown = JSON.parse(String(init.body));
    posted.push(payload);
    if (posted.length === 1) {
      return Response.json({
        version: 3,
        title: "Fixture",
        publishedAt: 1,
        html: "<!doctype html><head></head><body><p>Reviewed copy</p></body>",
        byline: null,
        token,
        blocked,
        findings: blocked
          ? [{ id: 1, kind: "api-key", location: "source", blocking: true, display: null }]
          : [],
        comparison: null,
      });
    }
    return Response.json({ slug: token, version: 3 });
  });
  const root = createRoot();
  const client = createTestQueryClient();
  const done = vi.fn();
  function approval(): TestInstance | undefined {
    return root.container.queryAll(
      (node) => node.type === "Button" && node.children[0] === "Make v3 public",
    )[0];
  }
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <MobileExplainerPublicReview access={access} id={id} onDone={done} />
        </QueryClientProvider>,
      );
    });
    await vi.waitFor(async () => {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(approval()?.props.disabled).toBe(true);
    });
    const press = approval()?.props.onPress;
    if (typeof press !== "function") throw new Error("Missing approval action");
    await act(async () => press());
    expect(posted).toEqual([{ action: "review", author: false }]);
    await previewReady(root.container);
    expect(approval()?.props.disabled).toBe(blocked);
    const approveCurrent = approval()?.props.onPress;
    if (typeof approveCurrent !== "function") throw new Error("Missing approval action");
    await act(async () => approveCurrent());
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(blocked ? 0 : 1));
    const expected: unknown[] = [{ action: "review", author: false }];
    if (!blocked) expected.push({ action: "approve", version: 3, token });
    expect(posted).toEqual(expected);
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});

function findButton(container: TestInstance, label: string) {
  return container.queryAll((node) => node.type === "Button" && node.children[0] === label)[0];
}

async function pressButton(container: TestInstance, label: string) {
  const onPress = findButton(container, label)?.props.onPress;
  if (typeof onPress !== "function") throw new Error(`Missing ${label} action`);
  await act(async () => onPress());
}

async function previewReady(container: TestInstance) {
  const event = container.queryAll((node) => node.type === "NativeExplainerReader")[0]?.props
    .onReaderEvent;
  if (typeof event !== "function") throw new Error("Missing native reader");
  await act(async () => event({ nativeEvent: { data: '{"kind":"explainer-review-ready"}' } }));
}

it("requires a new loaded preview after changing comparison or a same-version conflict", async () => {
  const posted: unknown[] = [];
  const newToken = "757bb02b-0efb-41af-83af-d0783dc81e87";
  const html = "<!doctype html><head></head><body><p>Reviewed copy</p></body>";
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (init.method === "GET")
      return Response.json({
        origin: "https://pages.example",
        latest: 3,
        link: { slug: token, version: 2 },
      });
    const payload: unknown = JSON.parse(String(init.body));
    posted.push(payload);
    if (posted.length === 2) return new Response(null, { status: 409 });
    if (posted.length === 5) return Response.json({ slug: token, version: 3 });
    return Response.json({
      version: 3,
      title: "Fixture",
      publishedAt: 1,
      html,
      byline: null,
      token: posted.length === 1 ? token : newToken,
      blocked: false,
      findings: [],
      comparison: {
        version: 2,
        html: html.replace("Reviewed", "Compared"),
        added: 1,
        removed: 0,
        modified: 0,
      },
    });
  });
  const root = createRoot();
  const done = vi.fn();
  const client = createTestQueryClient();
  const approve = () => findButton(root.container, "Make v3 public");
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <MobileExplainerPublicReview access={access} id={id} onDone={done} />
        </QueryClientProvider>,
      );
    });
    await vi.waitFor(async () => {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(approve()?.props.disabled).toBe(true);
    });
    await previewReady(root.container);
    expect(approve()?.props.disabled).toBe(false);
    await pressButton(root.container, "Hide changes");
    expect(approve()?.props.disabled).toBe(true);
    await previewReady(root.container);
    await pressButton(root.container, "Make v3 public");
    await vi.waitFor(async () => {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(findButton(root.container, "Refresh preview")).toBeDefined();
      expect(approve()?.props.disabled).toBe(true);
    });
    await pressButton(root.container, "Refresh preview");
    await vi.waitFor(async () => {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(findButton(root.container, "Refresh preview")).toBeUndefined();
      expect(approve()?.props.disabled).toBe(true);
    });
    await previewReady(root.container);
    expect(approve()?.props.disabled).toBe(false);
    const failed = root.container.queryAll((node) => node.type === "NativeExplainerReader")[0]
      ?.props.onUnavailable;
    if (typeof failed !== "function") throw new Error("Missing native error action");
    await act(async () => failed());
    expect(findButton(root.container, "Refresh preview")).toBeDefined();
    expect(approve()?.props.disabled).toBe(true);
    await pressButton(root.container, "Make v3 public");
    expect(posted).toHaveLength(3);
    await pressButton(root.container, "Refresh preview");
    await vi.waitFor(async () => {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(approve()?.props.disabled).toBe(true);
    });
    await previewReady(root.container);
    await pressButton(root.container, "Make v3 public");
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(posted).toEqual([
      { action: "review", author: false },
      { action: "approve", version: 3, token },
      { action: "review", author: false },
      { action: "review", author: false },
      { action: "approve", version: 3, token: newToken },
    ]);
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});

it("lists eligible Account Workspaces before any share and sends the selected Workspace ID", async () => {
  const target = "workspace-payments";
  const requests: unknown[] = [];
  const member = {
    id: target,
    name: "Payments",
    key: "PAY",
    address: "payments",
    formerAddresses: [],
    color: "tile-1",
    version: 1,
    role: "member",
    memberCount: 2,
    membersCanInvite: false,
    canInvite: false,
    createdAt: 1,
    updatedAt: 1,
  };
  let share: { entryId: string; workspaceId: string; sharedAt: number; projectId: null } | null =
    null;
  let listWorkspaces: () => void = () => undefined;
  const listed = new Promise<void>((resolve) => (listWorkspaces = resolve));
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(new Headers(init.headers).get("Authorization")).toBe(`Bearer ${bearer}`);
    switch (new URL(url).pathname) {
      case "/v1/workspaces":
        await listed;
        return Response.json([
          member,
          {
            ...member,
            id: "workspace-guest",
            address: "guest-workspace",
            name: "Guest Workspace",
            role: "guest",
          },
        ]);
      case explainerSharePath(id):
        if (init.method === "POST") {
          requests.push(JSON.parse(String(init.body)));
          share = { entryId: token, workspaceId: target, sharedAt: 1, projectId: null };
        }
        return Response.json(share);
      default:
        return Response.json({ origin: "https://pages.example", latest: 3, link: null });
    }
  });
  function ShareSheet() {
    const audiences = useMobileShareWorkspaces(access, true);
    const workspace = useMobileExplainerShare(access, id, true);
    const publicLink = useMobilePublicLink(access, id, true);
    return (
      <ExplainerShareSheet
        service={access.service}
        workspace={workspace}
        publicLink={publicLink}
        audiences={audiences}
        openReview={() => undefined}
      />
    );
  }
  const root = createRoot();
  const client = createTestQueryClient();
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <ShareSheet />
        </QueryClientProvider>,
      ),
    );
    await vi.waitFor(async () => {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(findButton(root.container, "Choose")).toBeDefined();
    });
    await pressButton(root.container, "Choose");
    const loading = () =>
      root.container.queryAll((node) => node.props.children === "Loading Workspaces…");
    expect(loading()).toHaveLength(1);
    await act(async () => listWorkspaces());
    await vi.waitFor(async () => {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(findButton(root.container, "Payments")).toBeDefined();
      expect(findButton(root.container, "Guest Workspace")).toBeUndefined();
      expect(loading()).toHaveLength(0);
    });
    await pressButton(root.container, "Payments");
    await vi.waitFor(async () => {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(
        root.container.queryAll(
          (node) =>
            node.type === "Toggle" && node.props.accessibilityLabel === "Share with Payments",
        ),
      ).toHaveLength(1);
    });
    expect(requests).toEqual([{ workspaceId: target, ifUnshared: true }]);
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});
