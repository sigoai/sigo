import type { FilePeekSliceVm, FilesRailSliceVm } from "sigo-native";

import { type DesktopMenuEntry, menuLabel } from "../ui/index.ts";
import type { FileViewMode } from "./FileBody.tsx";
import { NO_TERMINAL_REASON } from "./terminal-actions.ts";

export const EMPTY_FILES_RAIL_SLICE: FilesRailSliceVm = {
  open: false,
  activeTab: "files",
  environmentId: "",
  coreId: "",
  spaceId: "",
  rootHandle: "",
  rootName: "",
  rootDetail: "",
  rootPath: "",
  root: { isGitRepo: false, isLocal: true, pinned: false },
  offline: false,
  offlineTitle: "",
  offlineDetail: "",
  loading: false,
  filter: {
    open: false,
    query: "",
    totalMatches: null,
    truncated: false,
    limit: 2_000,
  },
  selectedPath: null,
  entries: [],
  changes: [],
  changesState: "loading",
  changesFileCount: 0,
  changesAdded: 0,
  changesRemoved: 0,
  error: null,
};

/** The views the user can switch between, none when there is only one. */
export function fileViewTabs(
  file: FilePeekSliceVm,
): readonly { readonly id: FileViewMode; readonly label: string }[] {
  if (file.freshness === "deleted") return [];
  if (file.views.isMarkdown) {
    return [
      { id: "preview", label: "Preview" },
      { id: "file", label: "Source" },
    ];
  }
  if (!file.views.hasDiff) return [];
  return [
    { id: "file", label: "File" },
    { id: "diff", label: "Changes" },
  ];
}

export const EMPTY_FILE_PEEK_SLICE: FilePeekSliceVm = {
  open: false,
  source: "rail",
  environmentId: "",
  coreId: "",
  rootHandle: "",
  path: "",
  resolvedPath: "",
  name: "",
  dir: "",
  viewMode: "file",
  views: { hasDiff: false, isMarkdown: false },
  kind: "text",
  freshness: "live",
  mime: "",
  content: "",
  imageId: null,
  writtenLines: [],
  diffPatch: "",
  added: 0,
  removed: 0,
  lineCount: 0,
  totalLineCount: 0,
  truncated: false,
  sizeBytes: 0,
  actions: { isLocal: true, canOpenExternally: true, canPinAsPane: true },
  liveAgent: null,
  originLabel: null,
  highlightLine: null,
  highlightColumn: null,
  error: null,
};

export function inferLanguageLabel(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".tsx")) return "TypeScript JSX";
  if (lower.endsWith(".ts") || lower.endsWith(".mts") || lower.endsWith(".cts")) {
    return "TypeScript";
  }
  if (lower.endsWith(".jsx")) return "JavaScript JSX";
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
    return "JavaScript";
  }
  if (lower.endsWith(".rs")) return "Rust";
  if (lower.endsWith(".md") || lower.endsWith(".mdx")) return "Markdown";
  if (lower.endsWith(".json") || lower.endsWith(".jsonc")) return "JSON";
  if (lower.endsWith(".toml")) return "TOML";
  if (lower.endsWith(".yaml") || lower.endsWith(".yml")) return "YAML";
  if (lower.endsWith(".proto")) return "Protobuf";
  if (lower.endsWith(".css")) return "CSS";
  if (lower.endsWith(".html")) return "HTML";
  if (lower.endsWith(".sh") || lower.endsWith(".zsh")) return "Shell";
  if (lower.endsWith(".png")) return "PNG";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "JPEG";
  if (lower.endsWith(".svg")) return "SVG";
  return "Plain text";
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** How many files match the filter. The bridge gives a number; a long one gets separators. */
export function formatFileCount(count: number): string {
  return `${String(count).replaceAll(/\B(?=(\d{3})+$)/gu, ",")} ${count === 1 ? "file" : "files"}`;
}

export function formatFileInfoFooter(peek: FilePeekSliceVm): string {
  if (peek.kind === "binary") {
    return `Binary · ${formatFileSize(peek.sizeBytes)}`;
  }
  if (peek.kind === "image") {
    return `${inferLanguageLabel(peek.name)} · ${formatFileSize(peek.sizeBytes)}`;
  }
  const lang = inferLanguageLabel(peek.name);
  if (peek.kind === "error") return lang;
  const lines = peek.totalLineCount > 0 ? peek.totalLineCount : peek.lineCount;
  if (lines > 0) {
    return `${lang} · ${lines} ${lines === 1 ? "line" : "lines"} · Read-only`;
  }
  return `${lang} · Read-only`;
}

export function gitStatusToneClass(status: string | null | undefined): string {
  if (status === "A") return "text-fg-diff-added";
  if (status === "D") return "text-fg-diff-removed";
  if (status === "M") return "text-accent";
  return "text-fg-subtle";
}

export function gitStatusLabel(status: string | null | undefined): string {
  if (status === "A") return "Added";
  if (status === "D") return "Deleted";
  if (status === "M") return "Modified";
  return "";
}

export interface FileContextMenuInput {
  /** A `gone` file was deleted from the working tree: only its change is left to see. */
  readonly kind: "file" | "directory" | "gone";
  readonly isLocal: boolean;
  readonly offline: boolean;
  /** Terminal that `Insert path` goes to, `null` when there is none. */
  readonly insertTarget: string | null;
  readonly onPeek: () => void;
  readonly onOpenAsPane: () => void;
  readonly onInsertPath: () => void;
  readonly onCopyPath: () => void;
  readonly onCopyRelativePath: () => void;
  readonly onOpenExternally: () => void;
  readonly onRevealInFinder: () => void;
}

/** The menu of a row in the Files rail (`DeskFiles.dc.html` `files=menu`). */
export function buildFileContextMenuItems(input: FileContextMenuInput): DesktopMenuEntry[] {
  const isFile = input.kind === "file";
  return [
    input.kind !== "directory" && {
      id: "file-peek",
      label: "Peek",
      icon: "eye",
      shortcut: "Space",
      disabled: input.offline,
      onSelect: input.onPeek,
    },
    isFile && {
      id: "file-open-pane",
      label: "Open as pane",
      icon: "columns-2",
      disabled: input.offline,
      onSelect: input.onOpenAsPane,
    },
    input.isLocal &&
      isFile && {
        id: "file-open-editor",
        label: "Open in default app",
        icon: "external-link",
        onSelect: input.onOpenExternally,
      },
    input.isLocal &&
      input.kind !== "gone" && {
        id: "file-reveal-finder",
        label: "Reveal in Finder",
        icon: "folder-open",
        onSelect: input.onRevealInFinder,
      },
    (input.kind !== "directory" || input.isLocal) && { type: "separator" },
    {
      id: "file-insert-path",
      label:
        input.insertTarget === null
          ? menuLabel("Insert path", NO_TERMINAL_REASON)
          : `Insert path (${input.insertTarget})`,
      icon: "terminal",
      disabled: input.insertTarget === null,
      onSelect: input.onInsertPath,
    },
    {
      id: "file-copy-path",
      label: "Copy path",
      icon: "copy",
      shortcut: "Alt+Cmd+C",
      onSelect: input.onCopyPath,
    },
    {
      id: "file-copy-relative-path",
      label: "Copy relative path",
      icon: "copy",
      onSelect: input.onCopyRelativePath,
    },
  ];
}
