import { createBotConversationStore } from "@sigo/bots/client";
import { localTaskHome, type LocalTask } from "@sigo/bots/contract";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { botHomeTabStore } from "../storage/preferences-storage.ts";
import { freshStart, localTask, native, sampleBot } from "../test/bot-chat.tsx";
import { outsideTarget } from "../test/bot-outside.ts";
import { byTestID, press, render, shows, textOf } from "../test/chat-harness.ts";
import { noLocalTasks } from "../test/no-local-tasks.ts";
import { nativeSheetFake } from "../test/trueSheetFake.ts";
import { SheetPresenceProvider } from "../ui/infra/sheet-presence/SheetPresenceProvider.tsx";
import { Sheet } from "../ui/infra/sheet/Sheet.tsx";
import { ActivitySummaryBlock } from "./bot-chat-activity.tsx";
import { BotHome, type BotHomeProps } from "./bot-home.tsx";
import { useBotHome, type BotHomeController } from "./use-bot-home.ts";

vi.mock("../environment/device-label.ts", () => ({
  mobileDeviceLabel: () => ({ name: "iPhone", kind: "phone" }),
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn(async () => true) }));
vi.mock("react-native", async () => (await import("../test/bot-chat.tsx")).reactNativeMock());
vi.mock("react-native-reanimated", async () =>
  (await import("../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("react-native-svg", async () => (await import("../test/bot-chat.tsx")).svgMock());
vi.mock("react-native-safe-area-context", async () =>
  (await import("../test/bot-chat.tsx")).safeAreaMock(),
);
vi.mock("../ui/patterns/menu/Menu.tsx", () => ({ Menu: "Menu" }));
vi.mock("../ui/index.ts", async () => (await import("../test/bot-chat.tsx")).uiMock());
vi.mock("../environment/relay.ts", () => ({
  relayConnectionFor: () => ({
    id: "env-mac",
    rpc: createFakeRpcClient(() => new Promise(() => undefined)),
  }),
}));
vi.mock("./use-discovery-refresh.ts", () => ({ useRefetchOnReadinessPush: () => undefined }));
vi.mock("./connectors/connectors-sheet.tsx", () => ({ ConnectorsRow: "ConnectorsRow" }));
vi.mock("./chat-apps-page.tsx", () => ({
  ChatAppsPage: "ChatAppsPage",
  ChatAppsRow: "ChatAppsRow",
}));
vi.mock("./bot-model-section.tsx", () => ({ BotModelSection: "BotModelSection" }));

afterEach(() => {
  nativeSheetFake.reset();
  vi.clearAllMocks();
});

const offline = async () => {
  throw new Error("This Bot conversation is offline.");
};

const NO_TASKS: readonly LocalTask[] = [];

function open(props: Partial<BotHomeProps> = {}) {
  const queries = createTestQueryClient();
  const place = {
    target: noLocalTasks().target,
    computer: "Studio",
    conversation: createBotConversationStore("iris"),
    cards: [],
    onCorrect: vi.fn(),
    offline: false,
    onTell: vi.fn(),
    onShowInChat: vi.fn(),
    openTerminal: () => undefined,
    onOpenChanges: vi.fn(),
    onOpenPreview: vi.fn(),
  };
  const onWrite = vi.fn();
  let home: BotHomeController | undefined;
  function Home({ tasks = NO_TASKS, ...more }: Partial<BotHomeProps>) {
    home = useBotHome();
    return (
      <BotHome
        home={home}
        now={62_000}
        tasks={tasks}
        taskHome={localTaskHome(tasks, { agent: "codex", now: 62_000 })}
        unread={undefined}
        taskPlace={place}
        onWrite={onWrite}
        onSaveDocument={async () => undefined}
        onChangeLevel={async () => undefined}
        onChangeGuardrails={async () => undefined}
        onOpenTerminal={vi.fn()}
        place={{
          service: new URL("https://relay.example"),
          environmentId: "env-mac",
          computerName: "Studio",
          online: true,
        }}
        bot={sampleBot()}
        documents={[]}
        outsideConversations={[]}
        outsideTarget={undefined}
        onOpenRoutine={vi.fn()}
        onOpenOutside={vi.fn()}
        onTryAgain={vi.fn()}
        modelReadiness={undefined}
        freshStart={freshStart}
        onFreshStarted={vi.fn()}
        onTogglePause={async () => undefined}
        onDeleteBot={() => undefined}
        {...more}
      />
    );
  }
  const page = (more: Partial<BotHomeProps>) => (
    <QueryClientProvider client={queries}>
      <Home {...props} {...more} />
    </QueryClientProvider>
  );
  const root = render(page({}));
  act(() => home?.open({ page: "tasks" }));
  const header = () => {
    const [found] = root.container.queryAll(({ type }) => type === "SheetHeader");
    if (!found) throw new Error("No header");
    return found.props;
  };
  return {
    root,
    place,
    onWrite,
    header,
    back: () => void act(() => header()["onBack"]()),
    show: (more: Partial<BotHomeProps>) => act(() => root.render(page(more))),
  };
}

const delivered: LocalTask = localTask("login", {
  state: "done",
  attempts: [
    {
      id: "a1",
      state: "delivered",
      origin: "dispatched",
      requirementsVersion: 1,
      createdAt: 1000,
      evidence: {
        changes: {
          kind: "captured",
          files: [{ path: "login.ts", kind: "modified", lines: { added: 1, removed: 0 } }],
          totalFiles: 1,
          addedLines: 1,
          removedLines: 0,
          leftOut: [],
        },
        checks: [],
        preview: { title: "Login page", asleep: true },
      },
    },
  ],
  acceptedRevision: 1,
  revisions: [
    {
      number: 1,
      attemptId: "a1",
      review: "accepted",
      summary: "Fixed it",
      presentedAt: 2000,
      answeredAt: 3000,
    },
  ],
});

describe("BotHome (IOSBotChat), its pages", () => {
  it("lists the files of a Task for its owner, and says which one it waits for", async () => {
    const file = {
      id: "log",
      name: "log.csv",
      mediaType: "text/csv",
      size: 1_258_291,
      kind: { type: "file" },
      bytes: { state: "kept" },
      quoted: false,
    } as const;
    const awaited = {
      state: "awaited",
      environmentId: "env_old",
      computerName: "MacBook",
    } as const;
    const { root, show } = open({ tasks: [localTask("login"), localTask("plain")] });
    act(() => byTestID(root, "bot-home-task-login").props.onPress());
    expect(textOf(root.container)).not.toContain("Only you");
    const [attempt] = localTask("login").attempts;
    if (!attempt) throw new Error("No attempt");
    show({
      tasks: [
        localTask("login", {
          attempts: [{ ...attempt, state: "queued" }],
          attachments: [
            { conversationId: "group_1", attachment: file },
            {
              conversationId: "group_1",
              attachment: { ...file, id: "b", name: "b.csv", bytes: awaited },
            },
          ],
        }),
      ],
    });
    const page = textOf(root.container);
    expect(page).toContain("FilesOnly you");
    expect(page).toContain("log.csv1.2 MB");
    expect(page).toContain("b.csvOn its way from MacBook");
    expect(page).toContain("Waits for \u2068b.csv\u2069");
  });
  it("opens Routines from About and explains why an offline computer cannot start one", async () => {
    const { root, header, back } = open({
      place: {
        service: new URL("https://relay.example"),
        environmentId: "env-mac",
        computerName: "Studio",
        online: false,
      },
    });
    await press(root, "About");
    act(() => byTestID(root, "bot-about-routines").props.onPress());
    expect(header()["title"]).toBe("Routines");
    expect(textOf(root.container)).toContain("Computer offline");
    back();
    expect(shows(root, "bot-home-about")).toBe(true);
  });
  it("switches the listed Routine with the version on screen and opens its history", async () => {
    const routine = {
      id: "daily",
      environmentId: "env-mac",
      botId: "iris",
      name: "Morning digest",
      instructions: "Report on changes",
      trigger: {
        trigger: { case: "schedule", value: { scheduleKind: "interval", intervalMs: 300000 } },
      },
      enabled: true,
      canEnable: true,
      version: 7,
      nextRunAt: 120000,
    };
    const call = vi.fn(({ method }: { method: string }) =>
      method === "ListRoutines" ? { routines: [routine] } : { routine, hits: [] },
    );
    const onOpenRoutine = vi.fn();
    const { root } = open({
      outsideTarget: { ...outsideTarget(sampleBot()), rpc: createFakeRpcClient(call) },
      onOpenRoutine,
    });
    await press(root, "About");
    act(() => byTestID(root, "bot-about-routines").props.onPress());
    await vi.waitFor(() => expect(textOf(root.container)).toContain("Morning digest"));
    expect(textOf(root.container)).toContain("Next");
    await press(root, "Switch Morning digest");
    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "ToggleRoutine",
        input: expect.objectContaining({ routineId: "daily", expectedVersion: 7, enabled: false }),
      }),
    );
    await press(root, "Morning digest");
    expect(onOpenRoutine).toHaveBeenCalledWith(expect.objectContaining({ id: "daily" }));
  });
  it("goes from About to a page behind a row, and back the same way", async () => {
    const { root, header, back } = open();
    await press(root, "About");
    expect(shows(root, "bot-home-about")).toBe(true);
    act(() => byTestID(root, "bot-about-rules").props.onPress());
    expect(header()["title"]).toBe("Rules");
    expect(shows(root, "bot-doc-soul")).toBe(true);
    back();
    expect(shows(root, "bot-home-about")).toBe(true);
    expect(header()["onBack"]).toBeUndefined();
  });

  it("reads the skills of the Bot, and names the one that waits to be read", async () => {
    const skill = {
      id: "s1",
      slug: "release-notes",
      name: "Release notes",
      description: "Draft them from what was merged",
      userAuthoredDescription: true,
      sourceKind: "user",
      trustStatus: "trusted",
      tainted: false,
      enabled: true,
      enabledForBot: false,
      inCatalog: false,
      activeVersionNumber: 1,
      versionCount: 1,
      referenceCount: 0,
      readOnly: false,
      createdAt: 1,
      updatedAt: 1,
    };
    const lint = {
      ...skill,
      id: "s2",
      slug: "team-lint",
      name: "Team lint",
      sourceKind: "imported",
      trustStatus: "untrusted",
      tainted: true,
      userAuthoredDescription: false,
    };
    const catalog = {
      entries: [],
      excludedTaintedCount: 1,
      truncatedCount: 0,
      estimatedTokens: 0,
      maxTokens: 2_000,
      promptText: "",
    };
    const call = vi.fn(({ method }: { method: string }) => {
      if (method === "ListSkills") return { skills: [skill, lint], catalog };
      if (method === "GetSkill")
        return {
          skill: {
            summary: skill,
            skillMarkdown: "---\nname: Release notes\n---\n\nRead what was merged.",
            references: [],
            versions: [],
          },
        };
      return { routines: [] };
    });
    const { root, header, back } = open({
      outsideTarget: { ...outsideTarget(sampleBot()), rpc: createFakeRpcClient(call) },
    });
    await press(root, "About");
    await vi.waitFor(() =>
      expect(byTestID(root, "bot-about-skills").props.accessibilityLabel).toContain(
        "Team lint waits for you to read it, Needs you",
      ),
    );
    act(() => byTestID(root, "bot-about-skills").props.onPress());
    expect(textOf(byTestID(root, "bot-skills"))).toContain(
      "To add or change one, use your computer.",
    );
    act(() => byTestID(root, "bot-skill-release-notes").props.onPress());
    await vi.waitFor(() => expect(shows(root, "bot-skill")).toBe(true));
    back();
    expect(header()["title"]).toBe("Skills");
    back();
    expect(shows(root, "bot-home-about")).toBe(true);
  });

  it("says what the Bot is for, or asks for it, and leads to Rules", () => {
    const { root, header, show } = open();
    act(() => {
      root.container
        .queryAll(({ props }) => props.accessibilityLabel === "About")[0]
        ?.props.onPress();
    });
    expect(textOf(byTestID(root, "bot-purpose"))).toBe("Say what Iris is for");
    show({
      documents: [
        {
          kind: "soul",
          fileName: "SOUL.md",
          content: "# Iris\n\nCheckout in acme-app\n",
          updatedAt: 1,
          updatedBy: "user",
          undoableChanges: [],
          undoneChanges: [],
        },
      ],
    });
    expect(textOf(byTestID(root, "bot-purpose"))).toBe("Checkout in acme-app");
    act(() => byTestID(root, "bot-purpose").props.onPress());
    expect(header()["title"]).toBe("Rules");
  });

  it("opens on the part that was open last", async () => {
    const first = open();
    await press(first.root, "Settings");
    expect(botHomeTabStore.getState()).toBe("settings");
    botHomeTabStore.setState("about");
  });

  it("goes back to the list when the Task it shows is gone", () => {
    const { root, header, show } = open({ tasks: [localTask("one"), localTask("two")] });
    act(() => byTestID(root, "bot-home-task-one").props.onPress());
    expect(shows(root, "bot-task-page-one")).toBe(true);
    expect(header()["onBack"]).toBeDefined();
    show({ tasks: [localTask("two")] });
    expect(shows(root, "bot-home-task-two")).toBe(true);
    expect(header()["onBack"]).toBeUndefined();
  });

  it("goes on only once the sheet of a phone is gone, and not when a person closes it", async () => {
    nativeSheetFake.autoSettle = false;
    let home: BotHomeController | undefined;
    function Phone() {
      home = useBotHome();
      return (
        <Sheet controller={home.sheet} testID="home">
          {null}
        </Sheet>
      );
    }
    render(
      <SheetPresenceProvider>
        <Phone />
      </SheetPresenceProvider>,
    );
    const sheet = nativeSheetFake.sheet("home");
    const then = vi.fn();
    await act(async () => home?.open({ page: "tasks" }));
    await act(async () => sheet.completePresent());
    await act(async () => home?.leave(then));
    expect(then).not.toHaveBeenCalled();
    await act(async () => sheet.completeDismiss());
    expect(then).toHaveBeenCalledOnce();

    await act(async () => home?.open({ page: "tasks" }));
    await act(async () => sheet.completePresent());
    await act(async () => sheet.userDismiss());
    expect(then).toHaveBeenCalledOnce();
  });
});

describe("BotHome (IOSBotChat), Tasks", () => {
  it("does not say that there are no Tasks while they cannot be read", async () => {
    const onRetry = vi.fn();
    const { root, onWrite, show } = open({
      unread: { text: "Could not read the Tasks of Iris.", onRetry },
    });
    expect(textOf(root.container)).not.toContain("No Tasks yet");
    await press(root, "Try again");
    expect(onRetry).toHaveBeenCalledOnce();

    show({ unread: undefined });
    await press(root, "Write to Iris");
    expect(onWrite).toHaveBeenCalledOnce();
  });

  it("opens the changes and the preview of a result, by the attempt that made it", () => {
    const { root, place } = open({ tasks: [delivered] });
    act(() => byTestID(root, "bot-home-task-login").props.onPress());
    act(() => byTestID(root, "bot-result-changes").props.onPress());
    expect(place.onOpenChanges).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ taskId: "login", revision: 1 }),
    );
    act(() => byTestID(root, "bot-result-preview").props.onPress());
    expect(place.onOpenPreview).toHaveBeenCalledExactlyOnceWith({
      attemptId: "a1",
      preview: { title: "Login page", asleep: true },
    });
  });

  it("leads to the chat, where a Task that needs its owner asks", async () => {
    const asks = localTask("asks", {
      state: "needs_you",
      openDecisions: [{ kind: "question", requestId: "q1" }],
    });
    const { root, place } = open({ tasks: [asks] });
    act(() => byTestID(root, "bot-home-task-asks").props.onPress());
    await press(root, "Show in chat");
    expect(place.onShowInChat).toHaveBeenCalledExactlyOnceWith("asks");
  });
});

describe("BotHome (IOSBotChat), what other people asked", () => {
  it("lists their conversations behind Chat apps, also one that the page was not told of", async () => {
    const onOpenOutside = vi.fn();
    const { root, back } = open({ onOpenOutside, outsideTarget: outsideTarget(sampleBot()) });
    await press(root, "Settings");
    const chatApps = () => root.container.queryAll(({ type }) => type === "ChatAppsPage")[0];
    act(() => root.container.queryAll(({ type }) => type === "ChatAppsRow")[0]?.props.onOpen());
    act(() => chatApps()?.props.onOpenOutside());
    const list = () => byTestID(root, "bot-outside-list");
    await act(() => vi.waitFor(() => expect(textOf(list())).toContain("Payout export")));
    expect(textOf(list())).toContain("#eng (Telegram)");
    act(() =>
      list()
        .queryAll(({ props }) => props.onPress !== undefined)[0]
        ?.props.onPress(),
    );
    expect(onOpenOutside).toHaveBeenCalledExactlyOnceWith("group");
    back();
    expect(chatApps()).toBeDefined();
  });
});

describe("BotHome (IOSBotChat), what is done with the Bot itself", () => {
  it("says when it was not paused, until the next try works", async () => {
    const onTogglePause = vi.fn(offline);
    const { root } = open({ onTogglePause });
    await press(root, "Settings");
    await press(root, "Pause");
    expect(textOf(byTestID(root, "bot-home-problem"))).toBe(
      "Not paused. Check the connection to Iris and try again.",
    );
    onTogglePause.mockImplementationOnce(async () => undefined as never);
    await press(root, "Pause");
    expect(shows(root, "bot-home-problem")).toBe(false);
  });

  it("deletes it only after the system asked", async () => {
    const onDeleteBot = vi.fn();
    const { root } = open({ onDeleteBot });
    await press(root, "Settings");
    await press(root, "Delete\u2026");
    expect(native.ask.mock.lastCall?.[0].title).toBe("Delete Iris?");
    expect(onDeleteBot).not.toHaveBeenCalled();
    await act(async () => native.confirm());
    expect(onDeleteBot).toHaveBeenCalledOnce();
  });
});

it("opens no work without steps, and says so while the Bot still works", () => {
  const work = (live: boolean) => (
    <ActivitySummaryBlock id="a" label="Worked for 1m" entries={[]} live={live} />
  );
  const root = render(work(false));
  expect(byTestID(root, "bot-activity-toggle-a").props.disabled).toBe(true);
  act(() => root.render(work(true)));
  act(() => byTestID(root, "bot-activity-toggle-a").props.onPress());
  expect(textOf(byTestID(root, "bot-activity-empty-a"))).toBe("No steps to show yet.");
});
