---
status: accepted
---

# Route Workbench terminal Commands by keyboard focus

Scratch, Terminal Peek, and a layout pane can be visible at the same time. A layout pane can stay selected while keyboard focus moves to Scratch. When each of those views registers Paste separately, the Command registry can see two handlers and disable the Command even though the focused terminal is clear to the user.

## Decision

- Register each terminal Command once in the Desktop and Web Workbench. Resolve keyboard shortcuts and native menu Commands through the same live focus and availability checks. The target is a terminal view instance, since two views of one terminal can have different selections and scroll positions. Layout selection still identifies the pane for layout operations and focus restoration. PTY input ownership continues to follow [ADR-0016](./0016-size-follows-attention.md).
- Paste follows the focused control. A terminal search field receives ordinary text paste. With focus on a Scratch header button or resize handle, the Terminal menu's Paste Command is unavailable and the paste shortcut sends no terminal input. Header actions such as Zoom Scratch remain available in their own scope. Paste in a focused terminal input area follows the usual input path, including deliberate first-paste takeover when focus is on an Observing Terminal Peek's screen.
- The Command palette captures the focused terminal view when it opens. An explicitly selected terminal Palette item can supply its own target for a Command that accepts that item. Opening the palette from the sidebar supplies no implicit terminal target. When the captured view becomes unavailable, execution ends without choosing a different view.
- An asynchronous paste stays bound to the view and input session that started it. Focus or input ownership changes, reconnects, and view replacement invalidate the pending paste. Before writing, confirm that the original binding is still valid.

Resolving the target from focus gives every terminal surface the same behavior without coordinating handler registration between Scratch, Peek, and layout panes. It also gives the native menu and Command palette a shared definition of which terminal a Command can affect.
