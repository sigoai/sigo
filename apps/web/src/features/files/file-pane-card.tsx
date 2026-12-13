// File pane card inside the shared layout (ADR-0039, Decisions 0021, 0025, 0081, FilePeek `pane` board, SIGO-432):
// uses the pane card shell with no tabs and no browsing history; header shows filename, root/branch meta,
// working-tree `+N −M` stats, `File | Diff` (or `Preview | Source` / `Preview | Source + Diff` for Markdown) switch,
// live agent-write tinting/status strip, and pane actions. Clicking Markdown links opens them in Peek without mutating the pane.

export {
  FilePaneView,
  type FilePaneMarkdownMode,
  type FilePaneMode,
  type FilePaneViewProps,
} from "./file-pane-view.tsx";
export { FilePaneCard, type FilePaneCardProps } from "./file-pane-connected.tsx";
export { UnknownPaneCard, type UnknownPaneCardProps } from "./file-pane-menu.tsx";
