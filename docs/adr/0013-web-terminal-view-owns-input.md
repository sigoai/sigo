---
status: accepted (CanvasRenderer reuse and ghostty-web parts superseded by ADR-0017 and ADR-0018; key/mouse encoding returned to client in ADR-0028)
---

# Web Terminal View Composed from Ghostty Parts with a Sigo-Owned Input Layer

> As of SIGO-187, `ghostty-web` was removed from the repository: terminal state moved to Terminal Host screen mirrors ([ADR-0017](./0017-terminal-host-owns-terminal-state.md)), rendering moved to the Rust renderer ([ADR-0018](./0018-rust-wgpu-terminal-renderer.md)), and later local wasm VT returned key/mouse encoding to the client ([ADR-0028](./0028-local-terminal-presentation.md)). This ADR's input-layer decisions (single focused hidden textarea, preedit rendering, commit-once semantics) remain in effect.

[ADR-0004](./0004-terminal-experience.md) established Ghostty VT as the shared emulation core and specified that the view owns active IME composition. Web and Desktop previously embedded `ghostty-web` 0.4.0's monolithic `Terminal` wrapper, which marked the mount container `contenteditable`, focused the container, and pinned a hidden textarea at the top-left without tracking the cursor—causing CJK IME candidate windows and preedit text to drop to the bottom-left of the pane. We replaced it in `packages/terminal-view` with our own assembly of `ghostty-web`'s exported building blocks and a Sigo-owned input layer: a single focused hidden textarea tracking the cursor cell, preedit text rendered at the cursor, and a single synchronous commit on composition end (inspired by xterm.js's `CompositionHelper` and Ovis's MIT-licensed libghostty + input layer).

## Considered options

- **Patch around the monolithic `Terminal` inside `terminal-observer.tsx`**: fights the wrapper's focus model indefinitely and cannot draw preedit text inside its render loop.
- **Patch or fork `ghostty-web`**: patches apply only to built `dist` and break on every upgrade; the needed building blocks were already exported.
- **Switch to xterm.js**: splits terminal emulation between Web and mobile (native libghostty), and xterm.js carries its own IME quirks.
- **EditContext API**: unsupported in Safari and Firefox, with IME regressions seen in CodeMirror and Monaco. Leave a clean seam in the input layer to add an EditContext backend once cross-browser support stabilizes.

## Consequences

- IME, paste, key encoding, and implicit-takeover hooks are maintained directly by Sigo.
- ~~Reuse `CanvasRenderer` initially and revisit a custom renderer after measuring baselines.~~ Superseded by [ADR-0018](./0018-rust-wgpu-terminal-renderer.md) (Rust + wgpu renderer, SIGO-182); input-layer decisions remain unchanged.
- Mobile continues using Expo + `expo-libghostty` native input (`UITextInput`) under the same behavioral contract (candidate box at cursor cell, preedit at cursor, single commit) without sharing Web input code.
- **Screen-reader layer owned by the view (SIGO-188)**: because canvas/Worker rendering is invisible to assistive tech, the view root mounts a visually hidden terminal-output list (one item per visible row, tracking the viewport during scrollback) and an `aria-live="polite"` announcement region. Updates never enter the render loop: content, scroll, and resize mark dirty and flush on a 100 ms throttle, mutating only changed rows. New output diffs against the previous screen and batches after 150 ms of quiet (or at most 1 s), summarizing bursts exceeding 10 lines or 500 characters; echoed user typing is suppressed, and hidden panes stay silent while rebuilding baselines quietly on show/resize. Neither element adds tab stops: keyboard navigation stays unchanged (Enter on the terminal region enters input mode; Shift+Esc returns to output for screen-reader line browsing).
