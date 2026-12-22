---
id: 0165
title: "Settings pages lead with what needs you: one thing on the right of a row, state only when something is wrong, problems say who they affect, and tinted blocks keep their content on the column edges"
group: Visual (decided 2026-12-20)
date: 2026-12-20
---

# 0165 Settings pages lead with what needs you: one thing on the right of a row, state only when something is wrong, problems say who they affect, and tinted blocks keep their content on the column edges

> Partly superseded by [0167](./0167-settings-window-on-s2.md) (2026-12-22): row lines, headings, boxed buttons and segmented controls. Saying one thing per row, and state only when something is wrong, stay.

> 2026-12-20. After [Decision 0164](./0164-settings-open-list-and-plain-copy.md) landed on the boards, the owner said the other Settings tabs still did not say clearly what each setting is or does ("表达设置不够直观"), and later that Usage and the model setup still needed work. Two rounds of variants followed: a second pass over every tab, then A / B options for Plan and usage, Models, Personal access tokens, and Account and devices. The owner took the recommended set. When reviewing it, the owner caught that the new-device notice in Devices did not line up with the rows below it; the alignment rule at the end of this record comes from that. Revises parts of 0164 and [Decision 0143](./0143-settings-forms-clarity.md).

## Background

- After 0164 the pages were calmer, but rows still carried three or four things each. The right side often held a status column, an action and a chevron, and the reader had to work out which one mattered.
- Plan and usage drew every limit as a bar and turned it red at 80%. A normal Free account (1 of 1 Workspace, 1 of 1 Bot) looked like an alarm.
- Models grouped providers per computer, which is how keys are stored, not the question people come with: can my Bots answer, and what do I fix? A rejected key said "Key rejected" without saying which Bots stopped.
- Shortcuts needed an Edit button to change a key, and the Option key was one four-way menu for two keys.
- Tinted blocks (the new-device notice, the plan block, the token note) had their own inner padding, so their icon, text and buttons sat 10–14px inside the rows around them.

## Decision

### Row anatomy (every Settings list)

- **Leading mark** only when it says what kind of thing the row is: a provider's logo, a computer, phone or browser glyph. Rows of one kind (tokens) have none.
- **Title line**: the name, plus at most one gray tag ("This computer") or an identifying prefix (a token's `sigo_pat_Ab3x…`).
- **Second line** starts with a state (a 6px dot and colored word) only when something is wrong or about to be: `● Key rejected 5 min ago`, `● Expires in 3 days`, `○ Offline for 3 days`. When everything is fine it says only the detail: "Coding plan · ChatGPT Plus", "Last used yesterday · Expires Mar 2". Words like "Working" and "Ready" are gone.
- **The right side holds one thing**: the fix (accent text or a light button), a quiet fact ("Used by Juno"), or a routine action ("Revoke…", "Remove…"). A row that opens something adds a faint chevron. Status columns on the right are gone.
- **A problem says who it affects**: `Key rejected 5 min ago · Iris and Atlas can't answer`.

### Tinted blocks keep their content on the column edges

A notice, the plan block, or a note with `fill-faint` sits inside the 640px column, but its fill bleeds outward by its own horizontal padding (negative side margins equal to the padding). Its leading mark, text and trailing buttons then sit on the same lines as the rows above and below. Gaps inside the block match the rows' gaps (16px between mark and text in Devices).

### Per page

- **General and This computer.** A status dot before the state: green online, attention when something needs you, hollow when offline or in progress. Titles are the computer's state in a few words: Online, "Online, with problems", Offline, Going online, Updating, Can't go online, Can't start, Needs an update (or "Desktop needs an update"), Removed.
- **Shortcuts.** The key itself is the button: click it to record a new one ("Click a key to change it"). Edit and Recalibrate are gone. Scopes are said plainly: "Anywhere in the workbench", "While typing in a terminal", "In the focused terminal". Back up and Restore defaults are separate rows; Restore defaults stays destructive and confirms.
- **Option keys.** One row per key, each a two-way segmented control, "Types characters" / "Acts as Alt". Until the two keys can be told apart, one "Option keys" row with a line on how to set them separately.
- **Plan and usage** (option B):
  - The plan is the only filled block on the page: name at 20px, one line, the one action that matters (Upgrade, Update payment, Keep Pro). Payment and cancel notices sit inside it.
  - Usage is a two-column grid of meters: name and count on one line, a full-width bar under it. Unlimited items are one line under the Usage heading ("No limit on Pro: …").
  - **Bar color.** Limits you fill one at a time (Workspaces you own and join, Bots, Routines, Custom MCP servers) stay neutral even when full: full only means the next one needs an upgrade. Usage that grows by itself and can stop work (Active Tasks, Storage, Cloud computer time) turns `status-attention` from 80%, the code's `NEAR_LIMIT`.
  - What the plan does not include is its own short group, "Not included on Free", with Compare plans beside its heading. "Cloud computer today" becomes "Cloud computer time".
  - Counting rules and the model note are one line each at the end: "Guests never count toward a limit, and inviting people is free"; "AI models aren't part of any plan. Bots use Sigo's free model; Routines need your own" with Open Models.
- **Models** (option B):
  - When something is wrong, a "Needs attention" group comes first. Each row names the provider and the computer, the problem and who it affects, with one button (Replace key, Add credit, Sign in).
  - Below it, every computer's providers as compact rows: name, detail, "Used by …", chevron. A provider with a problem keeps only its dot and short state there; its fix is in the group above.
  - With no problems the page is only the inventory.
  - The page intro says only why the list is per computer: "Keys and sign-ins stay on the computer you add them on". An offline computer is its heading plus one line under it, not a row.
  - A signed-out provider no Bot uses is not a warning: "Signed out · no Bot uses it yet", with Sign in.
- **Personal access tokens** (option A): name then the gray prefix; the second line is "Last used · Expires"; a token close to expiry leads with its dot. Creation date moves to the tooltip, the expiry column goes. The list says "Never expires"; the expiry picker keeps the choice "No expiry".
- **Account and devices** (option A's rows, option B's order):
  - "Devices that can access this computer" comes first, with the new-device notice, Add phone and "Ask before a new device connects". It is the part that can need you now. "My computers" follows.
  - The device or computer state leads its second line (`● Online · 14 terminals`); "cores" is gone. The account line is "GitHub · official server · end-to-end encrypted".
- **Appearance.** Unchanged.

### Exceptions to 0164's open list

Two blocks on two pages may have a fill: the plan block in Plan and usage, and the new-device and access-request notices in Devices. The usage grid is the only grid in a Settings form. Everything else stays an open list.

## Not covered

Web-platform variants of these tabs, token dialogs (create, show once, revoke), Devices removal and signed-out states, Shortcuts conflict states, and long or CJK names were not reviewed in this round. Workspace settings and mobile are still outside 0164 and 0165.

## Superseded old decisions

- [0164](./0164-settings-open-list-and-plain-copy.md): "progress bars only at 80% and above"; "groups have no background" for the two exceptions above; copy table rows for This computer titles, token expiry ("No expiry" in the list), Devices second lines and the account line, the Plan rows ("Cloud computer today", the counting sentence), and the Models intro and footer. Where 0164's table and these boards differ, the boards and this record win.
- [0143](./0143-settings-forms-clarity.md): status columns on the right of Settings lists; the Shortcuts Edit button; the four-way Option key menu.

## Corresponding check rules

- `pnpm design:render` for DeskSettingsGeneral, DeskComputerService, DeskKeyboardSettings, TerminalOptionSettings, DeskPlanUsage, DeskModels, DeskAccessTokens and DeskDevices shows the rules above in light and dark.
- `apps/web/src/ui/patterns/settings.spec.md` carries the row anatomy and the tinted-block alignment rule; code follows in its own change, and Gallery baselines for these pages move then.
