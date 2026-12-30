import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { pushContentSchema, pushAlertText } from "@sigo/notifications/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { setStringAsync } from "expo-clipboard";
import { act, createElement, type Ref } from "react";
import { Linking } from "react-native";
import { createRoot } from "test-renderer";
import { beforeEach, expect, it, vi } from "vitest";

import { eraseMobileOfflineSnapshots } from "../storage/offline-snapshot-db.ts";
import { useTaskPush } from "./mobile-push.ts";
import {
  Page,
  target,
  subject,
  result,
  documentResult,
  documentSubject,
  documentTarget,
  taskPage,
} from "./testing/task-detail-fixture.tsx";
const dismiss = vi.hoisted(() => vi.fn());
const platform = vi.hoisted(() => ({ OS: "ios" }));
const database = new DatabaseSync(":memory:");
beforeEach(() => {
  if (database.prepare("SELECT 1 FROM sqlite_master WHERE name = 'task_reply'").get())
    database.exec("DELETE FROM task_reply; DELETE FROM task_snapshot;");
});
vi.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 4,
  getItemAsync: async (key: string) => localStorage.getItem(key),
  setItemAsync: async (key: string, value: string) => localStorage.setItem(key, value),
}));
vi.mock("expo-crypto", () => ({
  randomUUID: () => crypto.randomUUID(),
  getRandomBytesAsync: async () => new Uint8Array(32),
}));
vi.mock("expo-sqlite", () => ({
  openDatabaseAsync: async () => ({
    getFirstAsync: async (sql: string, ...args: string[]) =>
      sql.startsWith("PRAGMA cipher_version")
        ? { cipher_version: "test" }
        : database.prepare(sql).get(...args),
    execAsync: async (sql: string) => database.exec(sql),
    getAllAsync: async (sql: string, ...args: string[]) => database.prepare(sql).all(...args),
    runAsync: async (sql: string, ...args: (string | number | string[])[]) =>
      database.prepare(sql).run(...args.flat()),
  }),
}));
vi.mock("../security/access-scopes.ts", () => ({
  bearerReceipt: (value: string) => createHash("sha256").update(value).digest("hex"),
  mobileAccess: { isClosed: () => false, listen: () => () => undefined },
}));
vi.mock("../environment/relay.ts", () => ({ prewarmMobileNotification: vi.fn() }));
const deviceId = crypto.randomUUID();
vi.mock("../push-notifications.ts", () => ({
  decodePush: vi.fn(),
  readAccountPushDevice: () => Promise.resolve(deviceId),
}));
vi.mock("./workspace-notifications.ts", () => ({ dismissReadTask: dismiss }));
vi.mock("expo-notifications", () => ({
  addNotificationReceivedListener: () => ({ remove: vi.fn() }),
}));
vi.mock("react-native-quick-base64", () => ({
  fromByteArray: (bytes: Uint8Array) => Buffer.from(bytes).toString("base64"),
}));
vi.mock("react-native", async () => {
  const { createElement, useImperativeHandle } = await import("react");
  const host = (name: string) => (props: Record<string, unknown>) =>
    createElement(name, props, props.children as never);
  return {
    Linking: { openURL: vi.fn() },
    Platform: platform,
    View: host("View"),
    Image: host("Image"),
    Modal: host("Modal"),
    ScrollView: ({ ref, ...props }: { ref: Ref<{ scrollTo: () => void }> }) => {
      useImperativeHandle(ref, () => ({ scrollTo: () => undefined }));
      return host("ScrollView")(props);
    },
    KeyboardAvoidingView: host("KeyboardAvoidingView"),
    Text: host("Text"),
    Pressable: host("Pressable"),
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 20, left: 0 }),
}));
vi.mock("../ui/index.ts", async () => ({
  useCopy: (await import("../ui/infra/use-copy/useCopy.ts")).useCopy,
  Input: (props: object) => createElement("Input", props),
  Button: (props: object) => createElement("Button", props),
  IconButton: (props: object) => createElement("IconButton", props),
  Skeleton: "Skeleton",
  SkeletonList: "SkeletonList",
}));
vi.mock("../account/account-client.ts", () => ({
  readBearer: () => Promise.resolve("bearer"),
  readStoredBearer: () => "bearer",
}));
vi.mock("./workspaces-api.ts", () => ({
  mobileWorkspacesApi: () => ({
    client: {
      members: {
        list: () =>
          Promise.resolve([
            { name: "Ada", accountId: "ada", you: true },
            { name: "Bea", accountId: "bea", you: false },
          ]),
      },
    },
  }),
}));

it("a reply to a retired task query cannot overwrite the newer offline snapshot", async () => {
  const read = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<AbortSignal>();
  let first = true;
  vi.stubGlobal("fetch", async (request: Request) => {
    if (!request.url.endsWith("/query")) return Response.json({ json: { result: [] } });
    if (first) {
      first = false;
      started.resolve(request.signal);
      return read.promise;
    }
    return Response.json({ json: { recoveryGeneration: 1, result } });
  });
  const root = createRoot();
  const client = createTestQueryClient();
  const render = (commentId: string) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Page commentId={commentId} />
        </QueryClientProvider>,
      ),
    );
  const saved = () => database.prepare("SELECT encoded FROM task_snapshot").get()?.encoded;
  try {
    await render("mention");
    const signal = await started.promise;
    await render("later");
    await vi.waitFor(() => expect(saved()).toContain("Pay suppliers"));
    const earlier = { ...result, task: { ...result.task, title: "Earlier title" } };
    await act(async () => {
      read.resolve(Response.json({ json: { recoveryGeneration: 1, result: earlier } }));
    });
    expect(saved()).toContain("Pay suppliers");
    expect(signal.aborted).toBe(true);
  } finally {
    act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});

it("opens at the mention, reads only the shown boundary and retries the same reply after a lost answer", async () => {
  const calls: unknown[] = [];
  let answer: (response: Response) => void = () => undefined;
  const read = new Promise<Response>((resolve) => {
    answer = resolve;
  });
  vi.stubGlobal("fetch", async (request: Request) => {
    if (request.url.endsWith("/query")) return read;
    const { json } = await request.json();
    calls.push(json);
    if (json.type === "comments.post") {
      if (calls.length === 3)
        return Response.json({ type: "upgrade_required", requiredVersion: 9 }, { status: 426 });
      throw new Error("Disconnected");
    }
    return Response.json({ json: { recoveryGeneration: 1, seq: 9, result: null } });
  });
  const root = createRoot();
  const client = createTestQueryClient();
  const byId = (id: string) => root.container.queryAll((node) => node.props.testID === id)[0];
  const text = () =>
    root.container
      .queryAll((node) => node.type === "Text")
      .flatMap((node) => node.children)
      .join(" ");
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Page />
        </QueryClientProvider>,
      ),
    );
    expect(text()).toContain(target.message);
    expect(calls).toEqual([]);
    const expanded = {
      ...result,
      task: { ...result.task, assignee: { ...result.task.assignee, badge: "new" } },
      project: {
        id: "a2502c1a-7653-45c2-a600-bfead39f6f02",
        briefMarkdown: "",
        defaultRepository: null,
        color: "blue",
      },
      commentThreads: structuredClone(result.commentThreads),
    };
    for (const thread of expanded.commentThreads) {
      Object.assign(thread.subject, { extra: true });
      for (const comment of thread.comments) Object.assign(comment.subject, { extra: true });
    }
    await act(async () =>
      answer(Response.json({ json: { recoveryGeneration: 1, result: expanded } })),
    );
    await vi.waitFor(() => expect(text()).toContain("Pay suppliers"));
    expect(calls).toEqual([]);
    act(() => {
      byId("task-scroll")?.props.onLayout({ nativeEvent: { layout: { height: 200 } } });
      byId("mentioned-comment")?.props.onLayout({
        nativeEvent: { layout: { y: 100, height: 50 } },
      });
      byId("comment-later")?.props.onLayout({ nativeEvent: { layout: { y: 700, height: 50 } } });
    });
    await vi.waitFor(() =>
      expect(calls).toMatchObject([
        {
          type: "comments.markUpdatesRead",
          payload: { subjects: [subject], through: 8, deviceId, commentIds: ["mention"] },
        },
      ]),
    );
    expect(dismiss).toHaveBeenCalledWith(
      new URL(target.service),
      "payments",
      subject,
      8,
      ["mention"],
      false,
    );
    act(() => byId("reply-input")?.props.onChangeText("可以"));
    await act(async () => byId("reply-send")?.props.onPress());
    await vi.waitFor(() => expect(text()).toContain("Sends when you are online"));
    await act(async () => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[1]).toMatchObject({
      type: "comments.post",
      payload: { threadId: "thread", body: "可以" },
    });
    expect(calls[2]).toEqual(calls[1]);
    await vi.waitFor(() => expect(text()).toContain("Update Sigo to open this Task"));
    expect(byId("reply-input")?.props.value).toBe("可以");
    expect(byId("reply-send")?.props.disabled).toBe(true);
    await act(async () => byId("reply-send")?.props.onPress());
    expect(calls).toHaveLength(3);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    client.clear();
  }
});

it("opens the full text of a future notification reason even when the Task requires an update", async () => {
  const content = pushContentSchema.parse({
    title: target.title,
    message: target.message,
    workspace: { ...target, reason: "future" },
    deliveryId: crypto.randomUUID(),
    state: "blocked",
    thread: "thread",
    tail: [],
  });
  expect(pushAlertText(content)).toEqual({ title: target.title, body: target.message });
  const service = new URL(target.service);
  const push = {
    service,
    task: { ...target, ...content.workspace, title: content.title, message: content.message ?? "" },
  };
  function Notification() {
    const task = useTaskPush(service, true);
    return (
      <>
        {createElement("Button", {
          testID: "tap",
          onPress: () => task.open(push, service, () => false),
        })}
        {task.page()}
      </>
    );
  }
  const root = createRoot();
  const client = createTestQueryClient();
  const byId = (id: string) => root.container.queryAll((node) => node.props.testID === id)[0];
  const text = () =>
    root.container
      .queryAll((node) => node.type === "Text")
      .flatMap((node) => node.children)
      .join(" ");
  const request = vi.fn(async () =>
    Response.json({ type: "upgrade_required", requiredVersion: 9 }, { status: 426 }),
  );
  vi.stubGlobal("fetch", request);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Notification />
        </QueryClientProvider>,
      ),
    );
    await act(async () => byId("tap")?.props.onPress());
    await vi.waitFor(() => expect(text()).toContain("Update Sigo to open this Task"));
    expect(text()).toContain(target.message);
    expect(text()).toContain(target.title);
    expect(request).toHaveBeenCalledOnce();
    await act(async () => byId("task-update")?.props.onPress());
    expect(Linking.openURL).toHaveBeenCalledWith("https://apps.apple.com/app/id6845472106");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    client.clear();
  }
});

it("returns from the Android Task to the same page and queues a reply offline", async () => {
  platform.OS = "android";
  const calls: unknown[] = [];
  vi.stubGlobal("fetch", async (request: Request) => {
    if (request.url.endsWith("/query"))
      return Response.json({ json: { recoveryGeneration: 1, result } });
    const { json } = await request.json();
    calls.push(json);
    if (json.type === "comments.post") {
      const comment = { ...result.commentThreads[0]?.comments[0], ...json.payload };
      return Response.json({ json: { recoveryGeneration: 1, seq: 10, result: { comment } } });
    }
    return Response.json({ json: { recoveryGeneration: 1, seq: 9, result: null } });
  });
  const service = new URL(target.service);
  const root = createRoot();
  const client = createTestQueryClient();
  const byId = (id: string) => root.container.queryAll((node) => node.props.testID === id)[0];
  const text = () =>
    root.container
      .queryAll((node) => node.type === "Text")
      .flatMap((node) => node.children)
      .join(" ");
  function OfflinePage() {
    const tasks = useTaskPush(service, true);
    return (
      <>
        {createElement("Button", {
          testID: "tap",
          onPress: () => tasks.open({ service, task: target }, service, () => false),
        })}
        {tasks.page()}
      </>
    );
  }
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <OfflinePage />
        </QueryClientProvider>,
      ),
    );
    await act(async () => byId("tap")?.props.onPress());
    await vi.waitFor(() => expect(byId("reply-input")?.props.editable).toBe(true));
    expect(byId("close-task")?.props.accessibilityLabel).toBe("Back");
    expect(byId("mentioned-comment")).toBeDefined();
    const modal = root.container.queryAll((node) => node.type === "Modal")[0];
    await act(async () => modal?.props.onRequestClose());
    expect(byId("mentioned-comment")).toBeUndefined();
    expect(byId("tap")).toBeDefined();
    onlineManager.setOnline(false);
    await act(async () => byId("tap")?.props.onPress());
    await vi.waitFor(() => expect(text()).toContain("Last read"));
    expect(text()).toContain("Pay suppliers");
    expect(byId("reply-input")?.props.submitBehavior).toBe("newline");
    act(() => {
      byId("task-scroll")?.props.onLayout({ nativeEvent: { layout: { height: 200 } } });
      byId("mentioned-comment")?.props.onLayout({ nativeEvent: { layout: { y: 50, height: 50 } } });
      byId("reply-input")?.props.onChangeText("可以");
    });
    expect(calls).toEqual([]);
    await act(async () => byId("reply-send")?.props.onPress());
    await vi.waitFor(() => expect(text()).toContain("Sends when you are online"));
    expect(calls).toEqual([]);
    await act(async () => onlineManager.setOnline(true));
    await vi.waitFor(() => expect(text()).not.toContain("Sends when you are online"));
    // A fresh response on reconnect may also mark the displayed comment read.
    expect(
      calls.filter((call) => Reflect.get(Object(call), "type") === "comments.post"),
    ).toMatchObject([{ type: "comments.post", payload: { body: "可以" } }]);
  } finally {
    act(() => root.unmount());
    platform.OS = "ios";
    onlineManager.setOnline(true);
    vi.unstubAllGlobals();
    client.clear();
  }
});

it("removes the local discussion when access pauses and offers verification", async () => {
  let paused = false;
  vi.stubGlobal("fetch", async (request: Request | URL) => {
    if (String(request).endsWith("/v1/lark/access"))
      return Response.json({
        workspaces: [
          { id: "payments", name: "Payments", company: "Acme", status: "paused", deadline: 1 },
        ],
      });
    return paused
      ? refusal("MEMBER_PAUSED", 404, "Workspace access paused.")
      : Response.json({ json: { recoveryGeneration: 1, result } });
  });
  const first = taskPage();
  const second = taskPage();
  const offline = taskPage();
  try {
    await first.open();
    await vi.waitFor(() => expect(first.text()).toContain("Pay suppliers"));
    first.close();
    paused = true;
    await second.open();
    await vi.waitFor(() => expect(second.text()).toContain("paused"));
    expect(second.text()).not.toContain("Pay suppliers");
    expect(second.byId("continue-with-lark")).toBeDefined();
    second.close();
    onlineManager.setOnline(false);
    await offline.open();
    await vi.waitFor(() => expect(offline.text()).toContain("Could not open this Task"));
    expect(offline.text()).not.toContain("Pay suppliers");
  } finally {
    offline.close();
    onlineManager.setOnline(true);
    vi.unstubAllGlobals();
  }
});

it("renders authorized Workspace images and opens only safe links", async () => {
  const path = "/v1/workspaces/payments/attachments/image123";
  const body = [
    "[@Ada](sigo://member/ada) [Review](https://example.com/review) [Unsafe](javascript:alert(1))",
    "![Receipt](" + path + ")",
    "![Tracker](https://tracker.example/image.png)",
    "![Other](/v1/workspaces/other/attachments/image123)",
    "![Vector](/v1/workspaces/payments/attachments/vector123)",
  ].join("\n\n");
  const context = structuredClone(result);
  for (const comment of context.commentThreads[0]?.comments ?? []) {
    if (comment.id === "mention") comment.body = body;
  }
  const images: string[] = [];
  vi.stubGlobal("fetch", async (request: Request | string, init?: RequestInit) => {
    if (typeof request !== "string")
      return Response.json({ json: { recoveryGeneration: 1, result: context } });
    images.push(request);
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer bearer");
    return request.endsWith("vector123")
      ? new Response("<svg/>", { headers: { "Content-Type": "image/svg+xml" } })
      : new Response("png", { headers: { "Content-Type": "image/png" } });
  });
  const page = taskPage();
  try {
    await page.open();
    const pictures = () => page.nodes.queryAll((node) => node.type === "Image");
    await vi.waitFor(() => expect(pictures()).toHaveLength(1));
    expect(pictures()[0]?.props).toMatchObject({
      accessibilityLabel: "Receipt",
      source: { uri: "data:image/png;base64,cG5n" },
    });
    expect(images.sort()).toEqual([
      target.service + path,
      target.service + path.replace("image123", "vector123"),
    ]);
    expect(page.text()).toContain("@Ada");
    const links = page.nodes.queryAll((node) => node.props.accessibilityRole === "link");
    expect(links.map((node) => node.children.join(""))).toEqual(["Review", "Tracker"]);
    await act(async () => links[0]?.props.onPress());
    expect(Linking.openURL).toHaveBeenCalledWith("https://example.com/review");
  } finally {
    page.close();
    vi.unstubAllGlobals();
  }
});

it("reads a visible Task mention across a gap without reading the earlier comment or assignment", async () => {
  const sent: unknown[] = [];
  const unread = {
    ...result.unread,
    firstCommentId: "first",
    comments: [{ id: "first", through: 6 }, ...result.unread.comments],
  };
  vi.stubGlobal("fetch", async (request: Request) => {
    if (request.url.endsWith("/query"))
      return Response.json({ json: { recoveryGeneration: 1, result: { ...result, unread } } });
    sent.push(await request.json());
    return Response.json({ json: { recoveryGeneration: 1, seq: 9, result: null } });
  });
  const page = taskPage();
  try {
    await page.open();
    await vi.waitFor(() => expect(page.byId("mentioned-comment")).toBeDefined());
    act(() => {
      page.byId("task-heading")?.props.onLayout({ nativeEvent: { layout: { y: 0, height: 90 } } });
      page.byId("task-scroll")?.props.onLayout({ nativeEvent: { layout: { height: 200 } } });
      page
        .byId("mentioned-comment")
        ?.props.onLayout({ nativeEvent: { layout: { y: 250, height: 50 } } });
      page.byId("task-scroll")?.props.onScroll({ nativeEvent: { contentOffset: { y: 250 } } });
    });
    await vi.waitFor(() =>
      expect(sent).toMatchObject([
        {
          json: {
            type: "comments.markUpdatesRead",
            payload: { subjects: [subject], through: 8, commentIds: ["mention"] },
          },
        },
      ]),
    );
    act(() =>
      page.byId("task-scroll")?.props.onScroll({ nativeEvent: { contentOffset: { y: 0 } } }),
    );
    await vi.waitFor(() =>
      expect(sent[1]).toMatchObject({
        json: { type: "comments.markUpdatesRead", payload: { heading: true, through: 9 } },
      }),
    );
  } finally {
    page.close();
    vi.unstubAllGlobals();
  }
});

function refusal(code: string, status: number, message: string) {
  return Response.json({ json: { defined: true, code, status, message } }, { status });
}

it.each(["workspace", "thread"])(
  "blocks a queued reply with a malformed %s key after restart",
  async (column) => {
    const sent: unknown[] = [];
    vi.stubGlobal("fetch", async (request: Request) => {
      if (request.url.endsWith("/query"))
        return Response.json({ json: { recoveryGeneration: 1, result } });
      sent.push(await request.json());
      return new Promise<Response>(() => undefined);
    });
    const first = taskPage();
    const restarted = taskPage();
    try {
      await first.open();
      await first.send("Keep my words");
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      first.close();
      database.exec(`UPDATE task_reply SET ${column} = zeroblob(1)`);
      await restarted.open();
      await vi.waitFor(() => expect(restarted.text()).toContain("Could not save this reply"));
      expect(sent).toHaveLength(1);
    } finally {
      restarted.close();
      vi.unstubAllGlobals();
    }
  },
);

it("resends the same comment and mutation after restart and accepts an expired receipt conflict", async () => {
  const sent: unknown[] = [];
  vi.stubGlobal("fetch", async (request: Request) => {
    if (request.url.endsWith("/query"))
      return Response.json({ json: { recoveryGeneration: 1, result } });
    sent.push(await request.json());
    if (sent.length === 1) return new Promise<Response>(() => undefined);
    return refusal("CONFLICT", 409, "Comment already exists.");
  });
  const first = taskPage();
  const restarted = taskPage();
  try {
    await first.open();
    await first.send("One reply");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    first.close();
    await restarted.open();
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual(sent[0]);
    await vi.waitFor(() => expect(restarted.text()).not.toContain("One reply"));
    expect(restarted.byId("reply-input")?.props.value).toBe("");
  } finally {
    restarted.close();
    vi.unstubAllGlobals();
  }
});

it("puts a refused reply before later typing and keeps it on reopening the thread", async () => {
  let answer: (value: Response) => void = () => undefined;
  const post = new Promise<Response>((resolve) => {
    answer = resolve;
  });
  vi.stubGlobal("fetch", async (request: Request) =>
    request.url.endsWith("/query")
      ? Response.json({ json: { recoveryGeneration: 1, result } })
      : post,
  );
  const page = taskPage();
  const reopened = taskPage();
  try {
    await page.open();
    await page.send("First");
    act(() => page.byId("reply-input")?.props.onChangeText("Second"));
    await act(async () => answer(refusal("INVALID_MUTATION", 400, "This reply is too long.")));
    await vi.waitFor(() => expect(page.text()).toContain("This reply is too long."));
    expect(page.byId("reply-input")?.props.value).toBe("First\nSecond");
    page.close();
    await reopened.open();
    await vi.waitFor(() => expect(reopened.byId("reply-input")?.props.editable).toBe(true));
    expect(reopened.byId("reply-input")?.props.value).toBe("First\nSecond");
  } finally {
    reopened.close();
    vi.unstubAllGlobals();
  }
});

it.each([
  [
    "This comment was deleted.",
    Response.json({ json: { recoveryGeneration: 1, result: { ...result, commentThreads: [] } } }),
  ],
  ["This Task was deleted.", Response.json({ json: { recoveryGeneration: 1, result: null } })],
  [
    "You are no longer a member of this Workspace.",
    refusal("NOT_FOUND", 404, "Workspace not found."),
  ],
])("offers the unsent text for copying when the page says %s", async (notice, response) => {
  let fresh = true;
  vi.stubGlobal("fetch", async () =>
    fresh ? Response.json({ json: { recoveryGeneration: 1, result } }) : response,
  );
  const page = taskPage();
  const reopened = taskPage();
  try {
    await page.open();
    await vi.waitFor(() => expect(page.byId("reply-input")?.props.editable).toBe(true));
    act(() => page.byId("reply-input")?.props.onChangeText("Please keep this"));
    page.close();
    fresh = false;
    await reopened.open();
    await vi.waitFor(() => expect(reopened.text()).toContain(notice));
    await act(async () => reopened.byId("copy-reply")?.props.onPress());
    expect(setStringAsync).toHaveBeenCalledWith("Please keep this");
  } finally {
    reopened.close();
    vi.unstubAllGlobals();
  }
});

it("clears drafts and offline reads on Service sign-out", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ json: { recoveryGeneration: 1, result } }));
  const before = taskPage();
  const after = taskPage();
  try {
    await before.open();
    await vi.waitFor(() => expect(before.byId("reply-input")?.props.editable).toBe(true));
    act(() => before.byId("reply-input")?.props.onChangeText("Private"));
    before.close();
    await eraseMobileOfflineSnapshots({ origin: target.service });
    onlineManager.setOnline(false);
    await after.open();
    await vi.waitFor(() => expect(after.text()).toContain("Check your connection"));
    expect(after.text()).toContain(target.message);
    expect(after.text()).not.toContain("Pay suppliers");
    expect(after.text()).not.toContain("Private");
  } finally {
    after.close();
    onlineManager.setOnline(true);
    vi.unstubAllGlobals();
  }
});

it("keeps separate drafts for two threads of the same Task", async () => {
  const second = structuredClone(result.commentThreads[0]!);
  second.id = "other";
  for (const comment of second.comments) {
    comment.id += "-other";
    comment.threadId = second.id;
  }
  const context = { ...result, commentThreads: [...result.commentThreads, second] };
  vi.stubGlobal("fetch", async () =>
    Response.json({ json: { recoveryGeneration: 1, result: context } }),
  );
  try {
    for (const [id, value] of [
      ["mention", "First"],
      ["mention-other", "Second"],
    ] as const) {
      const page = taskPage(id);
      await page.open();
      await vi.waitFor(() => expect(page.byId("reply-input")?.props.editable).toBe(true));
      act(() => page.byId("reply-input")?.props.onChangeText(value));
      page.close();
    }
    for (const [id, value] of [
      ["mention", "First"],
      ["mention-other", "Second"],
    ] as const) {
      const page = taskPage(id);
      await page.open();
      await vi.waitFor(() => expect(page.byId("reply-input")?.props.value).toBe(value));
      page.close();
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

it("opens the quoted Document thread, reads what was shown and sends a queued reply after restart", async () => {
  const calls: unknown[] = [];
  const queries: unknown[] = [];
  vi.stubGlobal("fetch", async (request: Request) => {
    const { json } = await request.json();
    if (request.url.endsWith("/query")) {
      queries.push(json);
      return Response.json({ json: { recoveryGeneration: 1, result: documentResult } });
    }
    calls.push(json);
    if (json.type === "comments.post") {
      const comment = { ...documentResult.commentThreads[0]?.comments[0], ...json.payload };
      return Response.json({ json: { recoveryGeneration: 1, seq: 10, result: { comment } } });
    }
    return Response.json({ json: { recoveryGeneration: 1, seq: 9, result: null } });
  });
  const page = taskPage("later", true);
  const reopened = taskPage("later", true);
  try {
    await page.open();
    await vi.waitFor(() => expect(page.text()).toContain("Within 30 days"));
    expect(queries).toMatchObject([
      {
        type: "comments.getDocumentThread",
        payload: { documentId: documentTarget.documentId, commentId: "later" },
      },
    ]);
    expect(page.text()).toContain("These words are gone:");
    expect(page.text()).toContain("Open the full Document on your computer.");
    expect(page.text()).toContain("Can we shorten this?");
    expect(page.text()).toContain("Payment terms");
    expect(calls).toEqual([]);
    act(() => {
      page.byId("task-scroll")?.props.onLayout({ nativeEvent: { layout: { height: 200 } } });
      page
        .byId("mentioned-comment")
        ?.props.onLayout({ nativeEvent: { layout: { y: 80, height: 60 } } });
    });
    await vi.waitFor(() =>
      expect(calls).toMatchObject([
        {
          type: "comments.markUpdatesRead",
          payload: { subjects: [documentSubject], commentIds: ["later"], through: 9, deviceId },
        },
      ]),
    );
    await act(async () => onlineManager.setOnline(false));
    await page.send("可以");
    await vi.waitFor(() => expect(page.text()).toContain("Sends when you are online"));
    page.close();
    await reopened.open();
    await vi.waitFor(() => expect(reopened.text()).toContain("Last read"));
    expect(reopened.text()).toContain("Within 30 days");
    expect(reopened.text()).toContain("可以");
    expect(calls).toHaveLength(1);
    await act(async () => onlineManager.setOnline(true));
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toMatchObject({
      type: "comments.post",
      payload: { threadId: "thread", body: "可以" },
    });
  } finally {
    reopened.close();
    onlineManager.setOnline(true);
    vi.unstubAllGlobals();
  }
});

it.each([
  ["This Document was deleted.", Response.json({ json: { recoveryGeneration: 1, result: null } })],
  ["You no longer have access to this Document.", refusal("FORBIDDEN", 403, "Access denied.")],
])("keeps a Document draft when the page says %s", async (notice, response) => {
  let fresh = true;
  vi.stubGlobal("fetch", async () =>
    fresh ? Response.json({ json: { recoveryGeneration: 1, result: documentResult } }) : response,
  );
  const page = taskPage("later", true);
  const reopened = taskPage("later", true);
  try {
    await page.open();
    await vi.waitFor(() => expect(page.byId("reply-input")?.props.editable).toBe(true));
    act(() => page.byId("reply-input")?.props.onChangeText("Keep my words"));
    page.close();
    fresh = false;
    await reopened.open();
    await vi.waitFor(() => expect(reopened.text()).toContain(notice));
    expect(reopened.text()).toContain("Keep my words");
    expect(reopened.text()).not.toContain("Within 30 days");
  } finally {
    reopened.close();
    vi.unstubAllGlobals();
  }
});

it("opens an assignment at the description and posts the first comment of a new discussion", async () => {
  const sent: unknown[] = [];
  vi.stubGlobal("fetch", async (request: Request) => {
    if (request.url.endsWith("/query"))
      return Response.json({ json: { recoveryGeneration: 1, result } });
    sent.push(await request.json());
    return new Promise<Response>(() => undefined);
  });
  const page = taskPage(null);
  try {
    await page.open();
    await vi.waitFor(() => expect(page.text()).toContain("Check payments"));
    expect(page.byId("mentioned-comment")).toBeUndefined();
    expect(page.text()).not.toContain("This comment was deleted.");
    expect(page.byId("reply-input")?.props.placeholder).toBe("Start a discussion...");
    act(() => {
      page.byId("task-scroll")?.props.onLayout({ nativeEvent: { layout: { height: 200 } } });
      page.byId("task-heading")?.props.onLayout({ nativeEvent: { layout: { y: 0, height: 90 } } });
    });
    await vi.waitFor(() =>
      expect(sent).toMatchObject([
        { json: { type: "comments.markUpdatesRead", payload: { through: 9, heading: true } } },
      ]),
    );
    await page.send("Which account?");
    await vi.waitFor(() =>
      expect(sent).toMatchObject([
        { json: { type: "comments.markUpdatesRead" } },
        {
          json: {
            type: "comments.post",
            payload: { id: expect.any(String), subject, body: "Which account?" },
          },
        },
      ]),
    );
    expect(JSON.stringify(sent)).not.toContain("threadId");
  } finally {
    page.close();
    vi.unstubAllGlobals();
  }
});
