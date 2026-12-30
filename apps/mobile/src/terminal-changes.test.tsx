// The Files client, its RPC and the diff reader are real; React Native and the ui kit are stubs.
import {
  DaemonRpcError,
  StatusCode,
  FilesChangeStatus,
  FilesDiffLineKind,
  FilesRootKind,
  FilesService,
} from "@sigo/daemon-protocol";
import type { FilesFileDiffReply } from "@sigo/files/client";
import { createTestQueryClient } from "@sigo/state/testing";
import type { InboxEntry } from "@sigo/terminals/contract";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "test-renderer";
import { expect, test, vi } from "vitest";

import type { EnvironmentConnection } from "./environment/connection.ts";
import type { MobileChangesDetail } from "./mobile-navigation.ts";
import { PageHeaderSlotProvider, type PageHeaderPatch } from "./page-header/page-header-slot.tsx";
import type { PageHeader } from "./page-header/page-header.ts";
import { publishInto } from "./page-header/testing.ts";
import { fileRows, TerminalChangesScreen } from "./terminal-changes.tsx";
import { terminalLink } from "./terminal-link.ts";
import { serveEnvironment } from "./test/environment-connection.ts";

const fake = vi.hoisted(() => ({
  environment: undefined as EnvironmentConnection | undefined,
  disconnectedAt: undefined as number | undefined,
  retry: vi.fn(),
  agent: undefined as InboxEntry | undefined,
}));

vi.mock("react-native", async () => {
  const { createElement, Fragment } = await import("react");
  return {
    Platform: { OS: "ios" },
    StyleSheet: { create: <T,>(styles: T) => styles },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
    // Draws every row, which the real list does for a short one.
    FlatList: ({ data, renderItem, ListHeaderComponent, ListFooterComponent }: any) =>
      createElement(
        Fragment,
        null,
        ListHeaderComponent,
        ...data.map((item: unknown, index: number) =>
          createElement(Fragment, { key: index }, renderItem({ item, index })),
        ),
        ListFooterComponent,
      ),
    Pressable: "Pressable",
    ScrollView: "ScrollView",
    Text: "Text",
    View: "View",
  };
});
vi.mock("react-native-reanimated", async () =>
  (await import("./test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 34, left: 0 }),
}));
vi.mock("@expo/vector-icons", () => ({ Ionicons: "Ionicons" }));
vi.mock("./ui/index.ts", async () => ({
  ...(await import("./ui/patterns/change-card/ChangeCard.tsx")),
  ...(await import("./ui/foundation/readingColumn.ts")),
  AgentMark: "AgentMark",
  Button: "Button",
  EmptyState: "EmptyState",
  PageTitle: "PageTitle",
}));
vi.mock("./lending/lending-context.ts", () => ({ useTerminalEntry: () => fake.agent }));
vi.mock("./platform/theme/useThemeColors.ts", () => ({ useThemeColors: () => ({}) }));
vi.mock("./security/access-scopes.ts", () => ({ clearMobileEnvironment: vi.fn() }));
vi.mock("./environment/relay.ts", () => ({ relayConnectionFor: () => fake.environment }));
vi.mock("./environment/environment-projection.ts", () => ({
  useEnvironmentProjection: () => ({
    state: { phase: "live", disconnectedAt: fake.disconnectedAt },
    retry: fake.retry,
  }),
}));

const root = {
  handle: "root-1",
  name: "repo",
  kind: FilesRootKind.GIT,
  branch: "main",
  hasBranch: true,
  isRemoteMachine: false,
  revision: 1,
  rootPath: "/tmp/repo",
  hasRootPath: true,
};
const change = (path: string, added: number, removed: number) => ({
  path,
  status: FilesChangeStatus.MODIFIED,
  added,
  hasAdded: true,
  removed,
  hasRemoved: true,
  binary: false,
  hasBinary: true,
});

const repository = (edit?: Promise<void>, loseRoot = false) =>
  serveEnvironment((server) => {
    let content = "added to";
    let watching = false;
    server.handleUnary(FilesService.method.openRoot, () => ({ root }));
    server.handleServerStream(FilesService.method.watchChanges, async function* () {
      if (watching && loseRoot)
        throw new DaemonRpcError(StatusCode.NOT_FOUND, "root_not_found", "Files root not found.");
      watching = true;
      yield { frame: { case: "ready", value: { root } } };
      const event = (seq: number) => ({
        frame: {
          case: "event" as const,
          value: {
            root,
            seq,
            snapshot: {
              root,
              isGitRepo: true,
              entries: [change("README.md", 3, 1), change("src/app.rs", 1, 0)],
              summary: { fileCount: 2, added: 4, removed: 1 },
              unavailable: false,
            },
          },
        },
      });
      yield event(1);
      if (edit) {
        await edit;
        content = "edited";
        yield event(2);
      }
    });
    server.handleServerStream(FilesService.method.readDiff, async function* (input) {
      yield {
        frame: {
          case: "meta",
          value: {
            meta: {
              root,
              path: input.path,
              status: FilesChangeStatus.MODIFIED,
              binary: false,
              oversized: false,
              sensitive: false,
              added: 1,
              removed: 0,
            },
            done: false,
          },
        },
      };
      yield {
        frame: {
          case: "hunks",
          value: {
            seq: 0,
            done: true,
            hunks: [
              {
                oldStart: 1,
                oldLines: 1,
                newStart: 1,
                newLines: 2,
                header: "@@ -1,1 +1,2 @@",
                lines: [
                  {
                    kind: FilesDiffLineKind.ADD,
                    text: `${content} ${input.path}`,
                    hasOldLine: false,
                    oldLine: 0,
                    hasNewLine: true,
                    newLine: 2,
                  },
                ],
              },
            ],
          },
        },
      };
    });
  });

const entry = (path?: string): MobileChangesDetail => ({
  kind: "changes",
  key: "changes",
  title: "Changes",
  link: terminalLink(new URL("https://sigo.test"), "env", {
    environmentId: "env",
    coreId: "core",
    terminalId: "t1",
  }),
  ...(path && { path }),
});

const queries = createTestQueryClient();
const page = (path?: string, onBack?: () => void): ReactElement => (
  <QueryClientProvider client={queries}>
    <TerminalChangesScreen entry={entry(path)} active onBack={onBack} />
  </QueryClientProvider>
);
const textOf = (renderer: Root) => JSON.stringify(renderer.container.toJSON());

async function open(node: ReactElement) {
  const renderer = createRoot({ textComponentTypes: ["Text", "Button"] });
  await act(async () => renderer.render(node));
  return renderer;
}
const headOf = (renderer: Root, file: string) =>
  renderer.container.queryAll(({ props }) => props["testID"] === `change-${file}`)[0];

test("offers a retry if the computer loses the root after the first snapshot", async () => {
  fake.environment = await repository(undefined, true);
  const renderer = await open(page());
  try {
    await vi.waitFor(() => expect(textOf(renderer)).toContain("added to README.md"));
    await vi.waitFor(() => expect(textOf(renderer)).toContain("Try again"), { timeout: 3_000 });
    expect(textOf(renderer)).not.toContain("added to README.md");
  } finally {
    await act(async () => renderer.unmount());
  }
});

test("refreshes the open diff when a later edit has the same line counts", async () => {
  const edit = Promise.withResolvers<void>();
  fake.environment = await repository(edit.promise);
  const renderer = await open(page("README.md"));
  try {
    await vi.waitFor(() => expect(textOf(renderer)).toContain("added to README.md"));
    edit.resolve();
    await vi.waitFor(() => expect(textOf(renderer)).toContain("edited README.md"));
    expect(textOf(renderer)).not.toContain("added to README.md");
  } finally {
    edit.resolve();
    await act(async () => renderer.unmount());
  }
});

test("shows the lines of every changed file under its name, and closes one with a tap", async () => {
  fake.environment = await repository();
  const renderer = await open(page());
  await vi.waitFor(() => expect(textOf(renderer)).toContain("added to src/app.rs"));
  expect(textOf(renderer)).toContain("2 files changed");
  expect(textOf(renderer)).toContain("added to README.md");

  await act(async () => headOf(renderer, "README.md")?.props["onPress"]());
  expect(textOf(renderer)).not.toContain("added to README.md");
  expect(headOf(renderer, "README.md")?.props["accessibilityState"]).toEqual({ expanded: false });
  expect(textOf(renderer)).toContain("added to src/app.rs");
  await act(async () => renderer.unmount());
});

test("names the agent in the bar, or only the Space that opened the page", async () => {
  fake.environment = await repository();
  const published: (PageHeaderPatch | undefined)[] = [];
  const bar = async (onBack?: () => void) => {
    const renderer = await open(
      <PageHeaderSlotProvider slots={publishInto(published)}>
        {page(undefined, onBack)}
      </PageHeaderSlotProvider>,
    );
    const place = (published.at(-1) as PageHeader).leadingView as ReactElement<{
      mark: ReactElement<{ reference?: unknown }>;
    }>;
    await act(async () => renderer.unmount());
    return place.props.mark.props.reference;
  };
  expect(await bar(vi.fn())).toEqual(entry().link.reference);
  expect(await bar()).toBeUndefined();
});

test("opens at the file that was tapped in the chat", async () => {
  fake.environment = await repository();
  const renderer = await open(page("src/app.rs"));
  await vi.waitFor(() => expect(textOf(renderer)).toContain("added to src/app.rs"));
  expect(textOf(renderer)).not.toContain("added to README.md");
  expect(textOf(renderer).indexOf("app.rs")).toBeLessThan(textOf(renderer).indexOf("README.md"));
  await act(async () => renderer.unmount());
});

test("offers to go on only once the agent has finished", async () => {
  fake.environment = await repository();
  const onBack = vi.fn();
  const agent = { reference: entry().link.reference, turn: 3, state: "in_progress" };
  fake.agent = agent as InboxEntry;
  const renderer = await open(page(undefined, onBack));
  await vi.waitFor(() => expect(textOf(renderer)).toContain("2 files changed"));
  expect(textOf(renderer)).not.toContain("Looks good");
  fake.agent = { ...agent, state: "done" } as InboxEntry;
  await act(async () => renderer.render(page(undefined, onBack)));
  const good = renderer.container.queryAll(({ props }) => props["children"] === "Looks good")[0];
  await act(async () => good?.props["onPress"]());
  expect(onBack).toHaveBeenCalledOnce();
  fake.agent = undefined;
  await act(async () => renderer.unmount());
});

test("says that the computer is offline and offers to try again", async () => {
  fake.environment = await repository();
  fake.disconnectedAt = 1;
  const renderer = await open(page());
  expect(textOf(renderer)).toContain("The changes did not load");
  expect(textOf(renderer)).toContain("is offline. The files are not affected.");
  const button = renderer.container.queryAll(({ type }) => type === "Button")[0];
  await act(async () => button?.props["onPress"]());
  expect(fake.retry).toHaveBeenCalledOnce();
  fake.disconnectedAt = undefined;
  await act(async () => renderer.unmount());
});

test("cuts long files into pieces, and says why a file has no lines", () => {
  const file = (path: string, binary = false) =>
    ({ path, status: "modified", added: 1, removed: 0, binary }) as Parameters<typeof fileRows>[0];
  const kinds = (rows: ReturnType<typeof fileRows>) =>
    rows.map((row) => (row.kind === "text" ? (row.text ?? "loading") : row.kind));
  const diff = (count: number, meta = {}) =>
    ({
      meta: { binary: false, oversized: false, sensitive: false, ...meta },
      hunks: [
        {
          newStart: 95,
          newLines: count,
          lines: Array.from({ length: count }, (_, at) => ({
            kind: "add",
            text: "x",
            newLine: 95 + at,
          })),
        },
      ],
    }) as unknown as FilesFileDiffReply;

  expect(kinds(fileRows(file("a.ts"), false, diff(1), false))).toEqual(["head"]);
  expect(kinds(fileRows(file("a.ts"), true, undefined, false))).toEqual(["head", "loading"]);
  const long = fileRows(file("a.ts"), true, diff(81), false);
  expect(kinds(long)).toEqual(["head", "lines", "lines", "lines"]);
  expect(
    long.map((row) => row.kind === "lines" && [row.lines.length, row.digits, row.last]),
  ).toEqual([false, [40, 3, false], [40, 3, false], [1, 3, true]]);
  expect(kinds(fileRows(file("menu.png", true), true, undefined, false))[1]).toContain("Pictures");
  expect(kinds(fileRows(file("a.ts"), true, diff(1, { oversized: true }), false))[1]).toContain(
    "too long",
  );
  expect(kinds(fileRows(file(".env"), true, diff(1, { sensitive: true }), false))[1]).toContain(
    "secrets",
  );
  expect(kinds(fileRows(file("a.ts"), true, undefined, true))[1]).toContain("did not load");
});
