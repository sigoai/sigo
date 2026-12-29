import { pushContentSchema, pushAlertText } from "@sigo/notifications/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type Ref } from "react";
import { Linking } from "react-native";
import { createRoot } from "test-renderer";
import { expect, it, vi } from "vitest";

import { useTaskPush } from "./mobile-push.ts";
import { TaskDetail } from "./task-detail.tsx";

vi.mock("../environment/relay.ts", () => ({ prewarmMobileNotification: vi.fn() }));
const deviceId = crypto.randomUUID();
const dismiss = vi.hoisted(() => vi.fn());
vi.mock("../push-notifications.ts", () => ({
  decodePush: vi.fn(),
  readAccountPushDevice: () => Promise.resolve(deviceId),
}));
vi.mock("../workspace-notifications.ts", () => ({ dismissReadTask: dismiss }));
vi.mock("expo-notifications", () => ({
  addNotificationReceivedListener: () => ({ remove: vi.fn() }),
}));
vi.mock("react-native", async () => {
  const { createElement, useImperativeHandle } = await import("react");
  const host = (name: string) => (props: Record<string, unknown>) =>
    createElement(name, props, props.children as never);
  return {
    Linking: { openURL: vi.fn() },
    Platform: { OS: "ios" },
    View: host("View"),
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
vi.mock("../ui/index.ts", () => ({
  Input: (props: object) => createElement("Input", props),
  Button: (props: object) => createElement("Button", props),
}));
vi.mock("../account/account-client.ts", () => ({ readBearer: () => Promise.resolve("bearer") }));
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

const subject = { kind: "task", id: "task" };
const target = {
  workspaceId: "payments",
  taskId: "task",
  commentId: "mention",
  reason: "mention",
  service: "https://sigo.example",
  title: "Bea in PAY-1",
  message: "@Ada Check this",
};
const result = {
  task: {
    id: "task",
    identifier: "PAY-1",
    title: "Pay suppliers",
    number: 1,
    statusId: "todo",
    priority: "none",
    assignee: { kind: "member", accountId: "bea" },
    dueDate: null,
    descriptionMarkdown: "Check payments",
    descriptionSource: "markdown",
    projectId: null,
    parentTaskId: null,
    subTaskOrderKey: null,
    manualOrderKey: "a",
    createdBy: "bea",
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    deletedBy: null,
  },
  status: null,
  contentTrust: "untrusted",
  project: null,
  unread: {
    firstCommentId: "mention",
    through: 9,
    comments: [
      { id: "mention", through: 8 },
      { id: "later", through: 9 },
    ],
  },
  commentThreads: [
    {
      id: "thread",
      subject,
      resolution: null,
      comments: [
        {
          id: "mention",
          subject,
          threadId: "thread",
          authorId: "bea",
          authorName: "Bea",
          body: "[@Ada](sigo://member/ada) Check this",
          via: null,
          createdAt: 1,
          editedAt: null,
          deletedAt: null,
          deletedBy: null,
        },
        {
          id: "later",
          subject,
          threadId: "thread",
          authorId: "bea",
          authorName: "Bea",
          body: "[@Ada](sigo://member/ada) Check this",
          via: null,
          createdAt: 1,
          editedAt: null,
          deletedAt: null,
          deletedBy: null,
        },
      ],
    },
  ],
};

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
    return Response.json({ json: { seq: 9, result: null } });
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
          <TaskDetail
            service={new URL(target.service)}
            target={target}
            active
            onClose={() => undefined}
          />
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
    await act(async () => answer(Response.json({ json: { result: expanded } })));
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
          payload: { subjects: [subject], through: 8, deviceId },
        },
      ]),
    );
    expect(dismiss).toHaveBeenCalledWith(new URL(target.service), "payments", "task", 8);
    act(() => byId("reply-input")?.props.onChangeText("可以"));
    await act(async () => byId("reply-send")?.props.onPress());
    await vi.waitFor(() => expect(text()).toContain("Could not send"));
    expect(byId("reply-input")?.props.value).toBe("可以");
    await act(async () => byId("reply-send")?.props.onPress());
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
    const task = useTaskPush();
    return (
      <>
        {createElement("Button", {
          testID: "tap",
          onPress: () => task.open(push, service, () => false),
        })}
        {task.page(true)}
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
