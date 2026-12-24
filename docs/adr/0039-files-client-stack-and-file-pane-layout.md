---
status: accepted
---

# Files Client Stack: One React-Free Core for Web, Desktop, and Mobile, Shiki with Pluggable Engines, Our Own Line Viewer, and File Panes in the Shared Layout

The Files rail, peek, and file pane ([0081](../design/decisions/0081-files-rail-peek-and-file-pane.md)) need a virtualized accessible tree, a read-only code and diff viewer, Markdown preview, and a new kind of pane. Web and Desktop ship first, but mobile (Expo, React Native 0.88, Hermes) must read the same files through the same Files channel without a second implementation of anything except rendering. The repository has no highlighter, Markdown, diff, or tree library. It already uses `@tanstack/react-virtual` and `@tanstack/react-query` on Web and `@shopify/flash-list` and `@tanstack/react-query` on mobile. Mobile already reaches Companion through an end-to-end encrypted Relay records tunnel (`apps/mobile/src/terminal-channel.ts`). Library facts were checked on 2026-12-07 (npm, bundlephobia, GitHub).

## Decision

- **Everything below rendering is React-free and shared by all three clients**:
  - `files/client`: the Files channel client (multiplexing, priorities, cancellation, reconnect), the tree model (loaded nodes, flattened visible rows, merged folder chains, expansion, selection, and scroll anchor per Files root), filter and changed-only projections, prefetch policy, and the offline snapshot logic behind a `FilesSnapshotCache` port.
  - `files/headless`: React hooks over that model, with no JSX and no DOM or React Native imports.
  - `packages/code-view`: the line model shared by File, Diff, and Changes (line windows, server diff hunks, tokens, selection ranges, "just written" ranges, wrapping rules), Markdown parsing to mdast (`remark-parse` and `remark-gfm`), and a tokenizer that takes an injected Shiki regex engine.
  - Mobile reuses the generalized streaming tunnel from [ADR-0038](./0038-files-context-and-files-channel.md) through its existing Relay connection, so it reaches Files exactly as Web does.
- **Only renderers are per platform**:
  - Web and Desktop: rows and lines through `@tanstack/react-virtual`, with a small WAI-ARIA tree adapter (`role="tree"`, `treeitem`, `aria-expanded`, `aria-level`, roving focus, and the standard arrow, Home, End, and type-ahead keys) on top of the shared model.
  - Mobile: rows and lines through FlashList, with React Native accessibility roles and actions mapped from the same model.
- **Highlighting**: Shiki 4 core with grammars loaded lazily per language and a CSS-variables theme. Every token maps to a `--syntax-*` token in `packages/design-tokens` for both themes, and mobile reads the same tokens from the generated native token module. No Shiki color theme ships. The engine is injected:
  - Web and Desktop: the JavaScript regex engine in a Web Worker.
  - Mobile: `react-native-shiki-engine` (native Oniguruma, MIT), behind the same injection point. Hermes support for the RegExp `v` flag that the JavaScript engine needs is unverified, and native Oniguruma also matches desktop highlighting exactly.
  - Every client paints plain text first and swaps in tokens. A missing or failing engine degrades to plain text, never to an error.
- **Our own line viewer, not a diff component library**: the viewer owns everything the design specifies: line numbers, sign column, In progress tint, selection toolbar, send to terminal, horizontal scroll for code, and wrapping for Markdown. The Changes view uses the same viewer on every platform.
- **Diffs** are parsed on the server from `git diff` output into structured hunks. Clients never parse patches. `diff` (jsdiff) runs on clients only to find lines changed between two reads of an open file.
- **Markdown**: parsed once to mdast in `packages/code-view`. Web renders mdast through `mdast-util-to-hast` and `hast-util-to-jsx-runtime`, the pipeline `react-markdown` itself uses. Mobile renders the same mdast with React Native components. Code blocks use the shared tokenizer, raw HTML is never rendered, and links open in the peek. The Chat view ([ADR-0012](./0012-chat-view-from-agent-transcripts.md)) reuses these renderers.
- **Images** arrive as bytes on the Files channel and are shown fitted, never upscaled. Web uses object URLs. Mobile uses in-memory data URIs, never the app cache directory. SVG is shown only as an image, never inlined.
- **File panes live in the shared `LayoutSnapshot`** as a block whose content is `{ file: { path } }`, where `path` is absolute on the tab's target core. A file pane is part of the layout like a split. It follows the same version-CAS writes, live sync, and undo as terminal panes, and continuing on another computer shows the same layout. A client that cannot render a file pane (Herdr App, or a phone layout before its design exists) keeps a placeholder, as the layout contract already requires for unknown content. The `herdr-app` document schema is coordinated upstream to accept the `file` content kind before release.
- **Send to terminal** reuses the guarded paste of the terminal data channel ([ADR-0028](./0028-local-terminal-presentation.md)) on every platform. It inserts `<relative path>:<from>-<to>`, never presses Enter, and takes control implicitly on an Observing terminal ([0012](../design/decisions/0012-implicit-take-control.md)).
- **Caching**:
  - Listings, content, and diffs live in the TanStack Query memory cache on every client, keyed by `(environmentId, rootHandle, path, revision)` and invalidated by `watch` notices. Content is never written to disk on any client. A deleted file keeps its last read version in memory only.
  - For "Computer offline", each device keeps a tree snapshot per Files root through `FilesSnapshotCache`: loaded folder names, Git marks, and expansion, without contents. The 20 most recent roots are kept, with at most 20,000 rows per root. Snapshots are cleared on sign-out and device revocation. Web and Desktop store it in IndexedDB. Mobile uses the app's existing local store. Both are registered in the Storage Data Dictionary.
  - Exception (2026-12-25, SIGO-1285): the Web workbench stores no snapshot. Its tree and content stay in memory, because names of files are private and a browser is often shared ([0193](../design/decisions/0193-web-files-and-changes.md)). It has no hover prefetch yet.
- **Prefetch**: on Web and Desktop, hovering a row for 120 ms requests the first metadata frame and the first content window at prefetch priority, and cancels when the pointer leaves. Mobile has no hover. It prefetches the row under a press-in and the selected row's neighbours. Sensitive files are never prefetched.

## Considered options

- **`@headless-tree/core` with `@headless-tree/react`**: small and accessible, but its React layer hands out DOM props, and whether it runs under React Native is unverified. The shared model would be split between a library on Web and our own code on mobile. Rejected for one React-free tree model with thin per-platform adapters.
- **`@pierre/diffs`**: covers virtualized file and diff views on Shiki with workers, but it renders in shadow DOM (DOM-only), adds about 172 KiB gzip, is a year old with frequent releases, and would still need a separate mobile renderer. Rejected.
- **CodeMirror 6 read-only**: a full editor for a read-only viewer, and DOM-only. Rejected.
- **Server-side tokenization**: keeps grammars out of clients, but inflates every relayed payload, which hurts mobile networks most, and moves presentation into Companion. Rejected because a native engine exists for mobile.
- **`react-markdown` as the Markdown entry point**: DOM-only and owns parsing. Rejected in favor of shared mdast with per-platform renderers built from the same unified pipeline.
- **`react-arborist`**: DOM-only, with a required `@dnd-kit` peer. Rejected.
- **`streamdown`** for Markdown: built for streaming LLM output, about 165 KiB gzip, Tailwind-coupled. Rejected.
- **Device-local file panes as an overlay on the shared layout**: creates a second layout authority that must be merged on every split, move, and close. Rejected in favor of one layout document.

## Consequences

- New client dependencies: `shiki` (core, JavaScript engine, lazy grammars), `react-native-shiki-engine` (mobile), `remark-parse`, `remark-gfm`, `mdast-util-to-hast`, `hast-util-to-jsx-runtime` (Web), and `diff`. Server dependencies are listed in ADR-0038.
- `react-native-shiki-engine` has a single maintainer. It sits behind the engine injection point, so replacing it touches one adapter.
- `packages/design-tokens` gains `--syntax-*` tokens for both themes and both platforms.
- The phone and tablet Files layouts are still a design decision (0081). This ADR only guarantees that, once designed, they need new renderers and no new data path.
- Adding `file` content to `LayoutSnapshot` waits on `herdr-app` schema coordination. Until then, file panes cannot ship, though the peek can.
