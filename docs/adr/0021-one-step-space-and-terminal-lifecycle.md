---
status: accepted
---

# One-Step Space Creation: Inherit Focused Directory, Share `herdr.*` Labels, Separate Close from End

> Desktop since [design decision 0182](../design/decisions/0182-closing-ends-and-agents-are-deleted.md) (2026-12-24): closing still sends `keep`, and Desktop ends the programs with `EndTerminal` when the undo notice goes. The wire contract below is unchanged.

SIGO-195 requires clicking `+` once to land directly in a new Space with a running login shell, and keeping Spaces, tabs, and terminals interoperable across Herdr App, rodeo, and Sigo on the same core. Previously, the creation dialog prompted for a name first and always started in the home directory, and terminals carried only Sigo's private `sigo.space` label—unrecognized by other clients and prone to re-attaching after closing a pane.

## Decision

- **`+` creates immediately without asking for a name**: computer-group `+` targets that computer's core, and the global `⌘K` action targets the current (local) target. The client sends a single `create-terminal` intent (`space` placement, login shell), then navigates into the new Space and focuses its first pane. The focused terminal's actual `cwd` is passed as the starting directory; if it belongs to a different core or is unavailable on the target machine, the environment falls back to the machine's home directory. Shared by Desktop and Web.
- **Persist the actual start directory in `Space.folder`**: `folder` records the first terminal's actual starting directory (from `terminal.get`'s `cwd`) for fallback placement and repository derivation. The environment checks via `stat` that any client-supplied directory exists on that machine before starting the shell.
- **Auto-name from the first terminal's live location**: new Spaces leave `name` empty. Display names resolve in priority order: explicit `name` → first terminal's Git checkout root → first terminal's current directory → last segment of `folder` → `Space N` (showing `~` for the target machine's home directory). Renaming to an empty string writes `""` and restores auto-naming across clients. When the first terminal changes directories, the Space name follows—matching Herdr App's `Model::space_name()` / `folder_name()` and sharing the same anchor as repository projection (SIGO-195).
- **Write shared `herdr.space` / `herdr.tab` labels**: newly created terminals carry the two label keys recognized by Herdr App and rodeo set to the layout's Space ID and Tab ID (or existing Tab ID on split), allowing other clients to place them automatically. On layout CAS conflicts, Sigo checks whether the terminal is already present in the document before retrying or reclaiming it.
- **Separate closing layout from ending terminals**: `close-pane` and `close-tab` add a `disposition` field. Default `keep` (**Close pane (keep running)** / **Close tab (keep running)**) removes the pane from layout and clears the `herdr.space` and `herdr.tab` labels while core keeps the program running so it can be resumed later; `end` (**End terminal**) updates layout first and then terminates the program. Defaulting to `keep` preserves compatibility with older clients.
- **Idempotent retries and safe reclamation**: retrying the same `create-terminal` ID never spawns a second terminal, and a terminal already placed in the shared document (e.g., by an external client) is never killed on conflict—only a terminal confirmed never to have entered the layout is reclaimed if retries exhaust or fail.

## Considered options

- **Prompt for directory and name in a dialog first**: adds friction and diverges from Herdr App's `+` flow. Rejected.
- **Freeze the initial directory name into `Space.name`**: prevents auto-naming when the directory changes and causes overwrites across clients. Rejected.
- **Kill the terminal when closing a pane**: matches Herdr App's `pane.close`, but breaks Sigo's promise that closing a pane keeps work running for other devices. Replaced by two explicit actions defaulting to keep-running.
- **Keep writing only `sigo.space`**: breaks cross-client continuity. Rejected.

## Consequences

- `create-terminal`'s `space` placement accepts optional `folder`, and `rename` accepts empty strings—both backward-compatible on the wire.
- Closing panes/tabs calls core's `terminal.kill` and `terminal.label`; label cleanup failures affect only external auto-attachment without failing the layout write.
- Detached (parked) terminals remain alive in core and visible to other clients even though they have no pane and do not appear in Inbox (unless reporting agent status); a dedicated parked-terminal picker in Sigo is deferred to a later ticket.
- Automatic layout placement still depends on external clients reading shared labels; Sigo guarantees accurate labels and duplicate-free conflict handling.

## Addendum 2026-12-17: undo for a close

- `restore-closed` puts a closed pane or tab back. The client sends the Space as it was before the close, holding only the affected tab. The Host daemon asks core which terminals are still live, then writes the layout once with the usual version check. It keeps original IDs, weights, and unknown fields, and never shows a terminal twice. Replaying the same intent writes nothing.
- The history belongs to the window that closed, not to the shared layout, so clients never undo each other's closes ([Design Decision 0153](../design/decisions/0153-close-keys-and-repeatable-undo.md)).
- Closing keeps the `sigo.name` label, so a terminal outside the layout keeps its name.
- `close-pane` accepts the disposition `end-if-idle`. The Host daemon ends the terminal only when its own shell is at the prompt with no child process. A shell that looks busy is checked again for about a second, because one that just started still runs its startup commands. Otherwise it changes nothing and replies `needs_confirmation`. Core does not announce foreground changes, so this is checked on request instead of projected.
- A Host daemon without these features rejects the request and changes nothing. The client then asks the user to update Sigo, or to confirm ending the terminal.
