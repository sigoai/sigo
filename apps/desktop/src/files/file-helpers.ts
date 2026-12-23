import type { FilePeekSliceVm, FilesRailSliceVm } from "sigo-native";

import type { DesktopMenuEntry } from "../ui/index.ts";

export const EMPTY_FILES_RAIL_SLICE: FilesRailSliceVm = {
  open: false,
  activeTab: "files",
  environmentId: "",
  spaceId: "",
  rootHandle: "",
  rootName: "",
  rootDetail: "",
  rootPath: "",
  isGitRepo: false,
  isLocal: true,
  pinned: false,
  offline: false,
  offlineDetail: "",
  loading: false,
  filterOpen: false,
  filterQuery: "",
  selectedPath: null,
  entries: [],
  changes: [],
  changesFileCount: 0,
  changesAdded: 0,
  changesRemoved: 0,
  error: null,
};

export const EMPTY_FILE_PEEK_SLICE: FilePeekSliceVm = {
  open: false,
  source: "rail",
  environmentId: "",
  rootHandle: "",
  path: "",
  resolvedPath: "",
  name: "",
  dir: "",
  viewMode: "file",
  hasDiff: false,
  isMarkdown: false,
  kind: "text",
  freshness: "live",
  mime: "",
  content: "",
  diffPatch: "",
  added: 0,
  removed: 0,
  lineCount: 0,
  totalLineCount: 0,
  truncated: false,
  sizeBytes: 0,
  isLocal: true,
  canOpenExternally: true,
  canPinAsPane: true,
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
  readonly path: string;
  readonly isLocal: boolean;
  readonly onPeek: () => void;
  readonly onOpenAsPane?: () => void;
  readonly onInsertPath?: () => void;
  readonly onCopyPath: () => void;
  readonly onCopyRelativePath: () => void;
  readonly onOpenExternally?: () => void;
  readonly onRevealInFinder?: () => void;
}

export function buildFileContextMenuItems(input: FileContextMenuInput): DesktopMenuEntry[] {
  const items: DesktopMenuEntry[] = [
    {
      id: "file-peek",
      label: "Peek",
      shortcut: "Space",
      onSelect: input.onPeek,
    },
    ...(input.onOpenAsPane
      ? [
          {
            id: "file-open-pane",
            label: "Open as pane",
            onSelect: input.onOpenAsPane,
          },
        ]
      : []),
    ...(input.onInsertPath
      ? [
          {
            id: "file-insert-path",
            label: "Insert path",
            onSelect: input.onInsertPath,
          },
        ]
      : []),
    { type: "separator" },
    {
      id: "file-copy-path",
      label: "Copy path",
      shortcut: "Alt+Cmd+C",
      onSelect: input.onCopyPath,
    },
    {
      id: "file-copy-relative-path",
      label: "Copy relative path",
      onSelect: input.onCopyRelativePath,
    },
  ];

  if (input.isLocal && (input.onOpenExternally || input.onRevealInFinder)) {
    items.push({ type: "separator" });
    if (input.onOpenExternally) {
      items.push({
        id: "file-open-editor",
        label: "Open in editor",
        onSelect: input.onOpenExternally,
      });
    }
    if (input.onRevealInFinder) {
      items.push({
        id: "file-reveal-finder",
        label: "Reveal in Finder",
        onSelect: input.onRevealInFinder,
      });
    }
  }

  return items;
}
