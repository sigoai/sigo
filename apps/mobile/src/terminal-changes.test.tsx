// The Files client, its RPC and the diff reader are real; React Native and the ui kit are stubs.
import {
  FilesChangeStatus,
  FilesDiffLineKind,
  FilesRootKind,
  FilesService,
} from "@sigo/daemon-protocol";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "test-renderer";
import { expect, test, vi } from "vitest";

import type { EnvironmentConnection } from "./environment/connection.ts";
import type { MobileChangesDetail } from "./mobile-navigation.ts";
import { TerminalChangesScreen } from "./terminal-changes.tsx";
import { terminalLink } from "./terminal-link.ts";
import { serveEnvironment } from "./test/environment-connection.ts";

const fake = vi.hoisted(() => ({
  environment: undefined as EnvironmentConnection | undefined,
  disconnectedAt: undefined as number | undefined,
  retry: vi.fn(),
}));

vi.mock("react-native", async () => {
  const { createElement, Fragment } = await import("react");
  return {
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
vi.mock("./ui/index.ts", () => ({
  Button: "Button",
  EmptyState: "EmptyState",
  Icon: "Icon",
  Spinner: "Spinner",
  Tag: "Tag",
}));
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

const repository = () =>
  serveEnvironment((server) => {
    server.handleUnary(FilesService.method.openRoot, () => ({ root }));
    server.handleServerStream(FilesService.method.watchChanges, async function* () {
      yield { frame: { case: "ready", value: { root } } };
      yield {
        frame: {
          case: "event",
          value: {
            root,
            seq: 1,
            snapshot: {
              root,
              isGitRepo: true,
              entries: [change("README.md", 3, 1), change("src/app.rs", 1, 0)],
              summary: { fileCount: 2, added: 4, removed: 1 },
              unavailable: false,
            },
          },
        },
      };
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
                    text: `added to ${input.path}`,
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
const page = (path: string | undefined, onFile: (path: string) => void): ReactElement => (
  <QueryClientProvider client={queries}>
    <TerminalChangesScreen entry={entry(path)} active onFile={onFile} />
  </QueryClientProvider>
);
const textOf = (renderer: Root) => JSON.stringify(renderer.container.toJSON());

test("lists the changed files of the terminal's repository and shows the diff of one", async () => {
  fake.environment = await repository();
  const onFile = vi.fn();
  const renderer = createRoot({ textComponentTypes: ["Text", "Button", "Tag"] });
  await act(async () => renderer.render(page(undefined, onFile)));
  await vi.waitFor(() => expect(textOf(renderer)).toContain("app.rs"));
  expect(textOf(renderer)).toContain("README.md");

  const row = renderer.container.queryAll(
    ({ props }) => props["accessibilityLabel"] === "src/app.rs",
  )[0];
  await act(async () => row?.props["onPress"]());
  expect(onFile).toHaveBeenCalledWith("src/app.rs");

  await act(async () => renderer.render(page("src/app.rs", onFile)));
  await vi.waitFor(() => expect(textOf(renderer)).toContain("added to src/app.rs"));
  await act(async () => renderer.unmount());
});

test("says that the computer is offline and offers Retry", async () => {
  fake.environment = await repository();
  fake.disconnectedAt = 1;
  const renderer = createRoot({ textComponentTypes: ["Text", "Button", "Tag"] });
  await act(async () => renderer.render(page(undefined, vi.fn())));
  expect(textOf(renderer)).toContain("Computer offline");
  const button = renderer.container.queryAll(({ type }) => type === "Button")[0];
  await act(async () => button?.props["onPress"]());
  expect(fake.retry).toHaveBeenCalledOnce();
  fake.disconnectedAt = undefined;
  await act(async () => renderer.unmount());
});
