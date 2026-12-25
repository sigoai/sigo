import type { FilePeekSliceVm, FilesRailSliceVm } from "sigo-native";

import { EMPTY_FILE_PEEK_SLICE, EMPTY_FILES_RAIL_SLICE } from "./file-helpers.ts";
import { LONG_CHANGES } from "./files-fixture-changes.ts";

export const SAMPLE_TSX_CONTENT = [
  "import { useState } from 'react';",
  "import { PaneFrame } from '../../ui/pane-frame';",
  "import { resolvePaneDrop } from './pane-drop';",
  "",
  "// Grid tracks follow the layout tree; a pane never resizes on focus.",
  "const GAP = 6;",
  "",
  "export function WorkspaceLayout({ layout, focusId }: WorkspaceLayoutProps) {",
  "  const [dragging, setDragging] = useState<PaneNode | null>(null);",
  "  return (",
  '    <div className="workbench-grid" style={tracks.style}>',
  "      {layout.panes.map((pane) => (",
  "        <PaneFrame key={pane.id} pane={pane} focused={pane.id === focusId} />",
  "      ))}",
  "    </div>",
  "  );",
  "}",
].join("\n");

export const SAMPLE_UNIFIED_PATCH = [
  "--- a/apps/web/src/features/workbench/workbench-layout.tsx",
  "+++ b/apps/web/src/features/workbench/workbench-layout.tsx",
  "@@ -5,5 +5,6 @@",
  "-// Grid tracks follow the layout tree.",
  "+// Grid tracks follow the layout tree; a pane never resizes on focus.",
  " const GAP = 6;",
  " ",
  " export function WorkspaceLayout({ layout, focusId }: WorkspaceLayoutProps) {",
  "+  const [dragging, setDragging] = useState<PaneNode | null>(null);",
  "   return (",
].join("\n");

export const SAMPLE_MARKDOWN_CONTENT = [
  "# Glossary",
  "Canonical product and architecture vocabulary. Use these terms in code, documentation and user-facing copy.",
  "",
  "## Environment",
  "A place where terminals run. Use Environment in architecture, domain and API concepts. The user-facing name is Computer.",
  "- My computers",
  "- This computer",
  "- Computer offline",
  "",
  "## Agent states",
  "Needs you, Working, Done, Idle and Error. A device that watches without typing is Observing.",
].join("\n");

export function makeFixtureFilesRailSlice(state: string): FilesRailSliceVm {
  const filtering = state === "filter" || state === "truncated";
  const offline = state === "offline" || state === "refused";
  const noChanges = state === "error" || state === "clean" || state === "nogit";
  const base: FilesRailSliceVm = {
    ...EMPTY_FILES_RAIL_SLICE,
    open: true,
    activeTab:
      state === "changed" ||
      state === "long" ||
      state === "clean" ||
      state === "nogit" ||
      state === "changesLoading"
        ? "changes"
        : "files",
    environmentId: "env-local",
    coreId: "core-local",
    spaceId: "space-1",
    rootHandle: "root-1",
    rootName: state === "nogit" ? "notes" : "sigo",
    rootDetail: state === "nogit" ? "" : "feat/sigo-13",
    rootPath: "/Users/dev/sigo",
    isGitRepo: state !== "nogit",
    isLocal: true,
    loading: state === "loading",
    offline,
    error:
      state === "error"
        ? "The folder is not available. Open a terminal in it and try again."
        : null,
    offlineTitle: offline ? "vps-tokyo is offline" : "",
    offlineDetail: offline
      ? "These are its files from 4 minutes ago. They open again when it is back."
      : "",
    filterOpen: filtering,
    filterQuery: filtering ? "pane" : "",
    filterTotalMatches: state === "truncated" ? 5_312 : filtering ? 2 : null,
    filterTruncated: state === "truncated",
    selectedPath:
      state === "drag" || state === "menu"
        ? "apps/web/src/ui/pane-frame.tsx"
        : offline
          ? null
          : "apps/web/src/features/workbench/workbench-layout.tsx",
    entries:
      state === "loading" || state === "error"
        ? []
        : filtering
          ? [
              {
                path: "apps/web/src/ui/pane-frame.tsx",
                name: "pane-frame.tsx",
                isDirectory: false,
                expanded: false,
                loading: false,
                listed: false,
                depth: 0,
                gitStatus: "M",
                containsChanges: false,
                ignored: false,
                liveAgent: null,
                matchStart: 0,
                matchEnd: 4,
              },
              {
                path: "apps/web/src/features/workbench/pane-drop.ts",
                name: "pane-drop.ts",
                isDirectory: false,
                expanded: false,
                loading: false,
                listed: false,
                depth: 0,
                gitStatus: "A",
                containsChanges: false,
                ignored: false,
                liveAgent: null,
                matchStart: 0,
                matchEnd: 4,
              },
            ]
          : [
              {
                path: ".agents",
                name: ".agents",
                isDirectory: true,
                expanded: false,
                loading: false,
                listed: false,
                depth: 0,
                gitStatus: null,
                containsChanges: false,
                ignored: false,
                liveAgent: null,
                matchStart: null,
                matchEnd: null,
              },
              {
                path: "apps",
                name: "apps",
                isDirectory: true,
                expanded: true,
                loading: false,
                listed: true,
                depth: 0,
                gitStatus: null,
                containsChanges: true,
                ignored: false,
                liveAgent: null,
                matchStart: null,
                matchEnd: null,
              },
              {
                path: "apps/desktop",
                name: "desktop",
                isDirectory: true,
                expanded: false,
                loading: false,
                listed: false,
                depth: 1,
                gitStatus: null,
                containsChanges: false,
                ignored: false,
                liveAgent: null,
                matchStart: null,
                matchEnd: null,
              },
              {
                path: "apps/web/src/features/workbench/workbench-layout.tsx",
                name: "workbench-layout.tsx",
                isDirectory: false,
                expanded: false,
                loading: false,
                listed: false,
                depth: 2,
                gitStatus: "M",
                containsChanges: false,
                ignored: false,
                liveAgent: "claude",
                matchStart: null,
                matchEnd: null,
              },
              {
                path: "apps/web/src/ui/pane-frame.tsx",
                name: "pane-frame.tsx",
                isDirectory: false,
                expanded: false,
                loading: false,
                listed: false,
                depth: 2,
                gitStatus: "M",
                containsChanges: false,
                ignored: false,
                liveAgent: null,
                matchStart: null,
                matchEnd: null,
              },
              {
                path: "AGENTS.md",
                name: "AGENTS.md",
                isDirectory: false,
                expanded: false,
                loading: false,
                listed: false,
                depth: 0,
                gitStatus: null,
                containsChanges: false,
                ignored: false,
                liveAgent: null,
                matchStart: null,
                matchEnd: null,
              },
            ],
    changesState: state === "nogit" ? "notGit" : state === "changesLoading" ? "loading" : "ready",
    changes:
      noChanges || state === "changesLoading"
        ? []
        : state === "long"
          ? LONG_CHANGES
          : [
              {
                path: "apps/web/src/features/workbench/workbench-layout.tsx",
                name: "workbench-layout.tsx",
                dir: "apps/web/src/features/workbench",
                status: "M",
                untracked: false,
                added: 18,
                removed: 4,
                binary: false,
                liveAgent: "claude",
              },
              {
                path: "apps/web/src/features/workbench/pane-drop.ts",
                name: "pane-drop.ts",
                dir: "apps/web/src/features/workbench",
                status: "A",
                untracked: true,
                added: 11,
                removed: 0,
                binary: false,
                liveAgent: null,
              },
              {
                path: "apps/web/src/ui/pane-frame.tsx",
                name: "pane-frame.tsx",
                dir: "apps/web/src/ui",
                status: "M",
                untracked: false,
                added: 12,
                removed: 3,
                binary: false,
                liveAgent: null,
              },
              {
                path: "apps/web/src/ui/pane-legacy.tsx",
                name: "pane-legacy.tsx",
                dir: "apps/web/src/ui",
                status: "D",
                untracked: false,
                added: 0,
                removed: 5,
                binary: false,
                liveAgent: null,
              },
              {
                path: "package.json",
                name: "package.json",
                dir: "",
                status: "M",
                untracked: false,
                added: 5,
                removed: 0,
                binary: false,
                liveAgent: null,
              },
            ],
    changesFileCount: noChanges || state === "changesLoading" ? 0 : state === "long" ? 32 : 5,
    changesAdded: state === "long" ? 14_366 : 46,
    changesRemoved: state === "long" ? 1 : 12,
  };
  return base;
}

/** Board states drawn as a pane beside terminals instead of the floating peek. */
export function isPaneState(state: string): boolean {
  return state.startsWith("pane");
}

export const SAMPLE_FILE_ERROR =
  "The file is outside the folders of your terminals. Open a terminal in its folder and try again.";

/** The state of the content: a pane shows the same states as the peek. */
function contentState(state: string): string {
  const shown = state.replace(/^pane(?=.)/u, "");
  return shown.charAt(0).toLowerCase() + shown.slice(1);
}

export function makeFixtureFilePeekSlice(boardState: string): FilePeekSliceVm {
  const state = contentState(boardState);
  const isPane = isPaneState(boardState);
  const base: FilePeekSliceVm = {
    ...EMPTY_FILE_PEEK_SLICE,
    open: !isPane,
    source: state === "fromTerminal" ? "terminal" : isPane ? "pane" : "rail",
    environmentId: "env-local",
    coreId: "core-local",
    rootHandle: "root-1",
    path: "apps/web/src/features/workbench/workbench-layout.tsx",
    resolvedPath: "/Users/dev/sigo/apps/web/src/features/workbench/workbench-layout.tsx",
    name: "workbench-layout.tsx",
    dir: "apps/web/src/features/workbench",
    viewMode: state === "diff" ? "diff" : state === "markdown" ? "preview" : "file",
    hasDiff: state === "diff" || state === "file" || state === "pane" || state === "selection",
    isMarkdown: state === "markdown",
    kind:
      state === "loading"
        ? "loading"
        : state === "image"
          ? "image"
          : state === "binary"
            ? "binary"
            : "text",
    freshness: state === "gone" ? "deleted" : state === "offline" ? "offline" : "live",
    content: state === "markdown" ? SAMPLE_MARKDOWN_CONTENT : SAMPLE_TSX_CONTENT,
    diffPatch: SAMPLE_UNIFIED_PATCH,
    added: 18,
    removed: 4,
    lineCount: state === "oversized" ? 2000 : 39,
    totalLineCount: state === "oversized" ? 48210 : 39,
    truncated: state === "oversized",
    sizeBytes: state === "binary" ? 2_400_000 : state === "image" ? 412_000 : 2_048,
    isLocal: true,
    canOpenExternally: true,
    canPinAsPane: !isPane && !["error", "binary", "gone"].includes(state),
    liveAgent: state === "file" ? "claude" : null,
    writtenLines: state === "file" ? [{ start: 5, end: 6 }] : [],
    originLabel: state === "fromTerminal" ? "Opened from pnpm dev:web" : null,
    highlightLine: state === "fromTerminal" ? 14 : null,
  };

  if (state === "error") {
    return { ...base, kind: "error", content: "", lineCount: 0, error: SAMPLE_FILE_ERROR };
  }
  if (state === "markdown") {
    return {
      ...base,
      name: "GLOSSARY.md",
      path: "GLOSSARY.md",
      dir: "",
      lineCount: 96,
      totalLineCount: 96,
    };
  }
  if (state === "binary") {
    return {
      ...base,
      name: "core-history.sqlite",
      path: "core-history.sqlite",
      dir: ".sigo",
      hasDiff: false,
    };
  }
  if (state === "image") {
    return {
      ...base,
      name: "default.dark.png",
      path: "docs/design/export/MainCards/default.dark.png",
      dir: "docs/design/export/MainCards",
      resolvedPath: "",
      hasDiff: false,
    };
  }
  return base;
}
