import { createHash } from "node:crypto";

import { MOBILE_APP_ORIGIN } from "@sigo/accounts/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { afterEach, expect, it, vi } from "vitest";

import { MobileExplainerPublicReview } from "./explainer-public-review.tsx";

const bearer = vi.hoisted(() => "fixture-mobile-session");
vi.mock("../account/account-client.ts", () => ({ readBearer: async () => bearer }));
vi.mock("../inbox/inbox-screen.tsx", () => ({ useNow: () => 1 }));
vi.mock("../storage/offline-snapshot-db.ts", () => ({}));
vi.mock("../security/access-scopes.ts", async () => {
  const { createAccessScopeCoordinator } = await import("@sigo/state/react");
  return { mobileAccess: createAccessScopeCoordinator(async () => undefined) };
});
vi.mock("../page-header/page-header-slot.tsx", () => ({ PageHeaderDeclaration: () => null }));
vi.mock("../page-header/page-header.ts", () => ({ backItem: () => ({}) }));
vi.mock("./native-explainer-reader.tsx", () => ({ NativeExplainerReader: () => null }));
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
  return { Button: host("Button"), Toggle: host("Toggle"), LoadingPanel: host("LoadingPanel") };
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
          <MobileExplainerPublicReview access={access} id={id} onBack={undefined} onDone={done} />
        </QueryClientProvider>,
      );
    });
    await vi.waitFor(async () => {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(approval()?.props.disabled).toBe(blocked);
    });
    const press = approval()?.props.onPress;
    if (typeof press !== "function") throw new Error("Missing approval action");
    await act(async () => press());
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(blocked ? 0 : 1));
    const expected: unknown[] = [{ action: "review", author: false }];
    if (!blocked) expected.push({ action: "approve", version: 3, token });
    expect(posted).toEqual(expected);
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});
