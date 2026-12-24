---
status: accepted ("pasting the path via Terminal Host" updated to client-side paste over the data channel in ADR-0028)
---

# Terminal Image Paste via Native Key Forwarding or Target-Machine Files

Terminal programs can read the desktop clipboard natively when running on the same computer. Because Sigo also lets users continue a terminal from a browser, phone, or another computer—where the clipboard lives on the user's local device—same-computer desktop shortcuts follow Herdr App's platform rules, while cross-clipboard image paste uploads the image through `herdr-core` to the target terminal's machine and pastes the resulting file path.

## Keys and clipboard

- On macOS and Linux Desktop focused in a same-computer terminal, `Ctrl+V` forwards as a terminal key encoded according to the terminal's current keyboard mode. Same-computer status is determined jointly by connection type and terminal route; machine targets and relayed environments use cross-machine rules.
- Across machines on Desktop, `Ctrl+V` triggers the file-path upload flow whenever the clipboard holds an image; when the clipboard is readable with no image, macOS/Linux forward the key while Windows pastes text. On Windows same-computer Desktop, `Ctrl+V` pastes text. Explicit **Paste** actions accept either images or text on every desktop platform while keeping native OS paste shortcuts intact.
- Browsers handle user-triggered native `paste` events first. When `Ctrl+V` needs to probe for an image, it requests clipboard read inside the key gesture and points users to the system paste shortcut if denied. The Web workbench does not probe yet _(2026-12-24, SIGO-1279)_: in a browser on macOS `Ctrl+V` stays a terminal key and `Cmd+V` pastes the image. Mobile reads images through the OS paste entry. Platform adapters coalesce each gesture into a single operation.
- Image sources cover both clipboard bitmaps and copied image files; images take precedence when present, while plain text follows normal text paste. TUIs interpret the received key or path and render attachments on their own; paste only inserts content and never auto-submits.

## Files and input

- Platform adapters read the clipboard while the workbench binds the operation to the initiating terminal instance, pane, scene, and control generation. Companion authorizes uploads using existing Access sessions and terminal control permissions (machine targets inherit host authorization). `herdr-core` owns saving and cleaning up files on disk; clients use only the target-machine path returned by core and format it for the target platform.
- Uploads run over an independent bounded channel (end-to-end encrypted over the relay) with chunking, backpressure, and cancellation so terminal keys and output keep flowing during upload. Only images passing size and format checks (capped by target core capabilities) are written; once saved, the formatted path is sent through guarded paste with mode validation and write receipts.
- Typing never waits for an upload and never cancels it _(2026-12-24, SIGO-1279; before that, newer input in the same pane canceled the paste)_. Keys, Enter included, go out at once. The path is pasted at the cursor when the upload ends, as one uninterrupted write that never lands inside a text paste that is still open. The pane shows the upload and offers Cancel. Cancel, switching panes/scenes, target terminal instance changes, loss of control, device revocation, or disconnects end any unsubmitted paste. Before inserting the path, the client re-verifies target identity and control generation—if another device took control in the meantime, the late paste aborts even if focus returns later. Control is required for the whole upload: the Host daemon accepts each chunk only at the current control generation, and a new take ends the uploads of the one before it.
- Web sends at most 4 unconfirmed chunks of 32 KiB, numbered with the keys by `TerminalMachine`. A stream takes one message for each round trip, so the browser and the Host daemon join the records that wait into one message. Measured 2026-12-24 with a 300 ms round trip: 26 keys typed within 0.5 s during an upload arrived within 2.7 s, and an image went at about 100 KB/s. With only the browser joining records, those keys took 4.6 s.
- Files already saved on disk before cancellation are cleaned up by core's terminal-file lifecycle. Upload failures and path-write failures report distinctly; paths submitted before a lost ack report unknown outcome and leave retry to the user.

### Implementation boundaries

- `herdr-core` 0.1.22's file RPC verifies terminal address, liveness, and chunked connection ownership, but lacks expected-PID or creation-time preconditions. Sigo re-verifies the instance before and after save and again on the active stream; if a terminal address is replaced in the tiny gap between check and RPC, the file may land in the new instance's directory (cleaned up by core), while the path is never pasted into the new instance.
- POSIX paths use POSIX shell quoting. Windows absolute paths choose quoting based on the foreground process reported by the target core after save: single-quoted literals for PowerShell, double quotes rejecting variable-expansion risks for `cmd`, and plain unambiguous double-quoted paths only when the foreground is a TUI or unknown. Because foreground inspection is a point-in-time snapshot, the running shell or TUI performs final parsing.

This design preserves native TUI clipboard handling on local desktops while enabling image paste from browsers, phones, and remote computers without blocking typing during uploads.

## Verification

- Compare same-computer Desktop against Herdr App under identical TUI versions and clipboards: verify real PTY key encoding, attachment behavior in Codex, Claude Code, and OpenCode, Vim visual-block mode, and platform text paste.
- Verify native paste entries across browsers, cross-machine Desktop, and mobile against isolated real cores—checking saved bytes and paths with spaces/Unicode over both Sigo relay and `hc machine` targets, asserting a single path per gesture and uninterrupted typing during upload.
- Inject controlled upload and ack latency to verify pane-switch-and-return, stolen control, typing during the upload (exact PTY byte order), terminal-address reuse, revocation, and disconnects, distinguishing unsent, written, and unknown outcomes against actual files and PTY bytes.

Related ADRs: [ADR-0017](./0017-terminal-host-owns-terminal-state.md), [ADR-0024](./0024-machine-target-inherits-host-authorization.md), [ADR-0025](./0025-unified-workbench-scene-handoff.md), [ADR-0026](./0026-relay-screen-takeover.md), and [ADR-0028](./0028-local-terminal-presentation.md). References: [Herdr App paste command](https://github.com/herdrdev/herdr-app/blob/master/docs/commands.md#terminalpaste_image) and [herdr-core file protocol](https://github.com/herdrdev/herdr-core/blob/master/schema/README.md).
