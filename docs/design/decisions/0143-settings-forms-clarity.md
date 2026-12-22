---
id: 0143
title: "Settings forms: one section and control pattern on every tab, the most used settings first, one-line explanations, Advanced groups, and confirmed destructive actions"
group: Visual (decided 2026-12-15)
date: 2026-12-15
---

# 0143 Settings forms: one section and control pattern on every tab, the most used settings first, one-line explanations, Advanced groups, and confirmed destructive actions

> Partly superseded by [0167](./0167-settings-window-on-s2.md) (2026-12-22): grouped sections and headings give way to plain rows. Changes still apply at once, and destructive actions still confirm.

> 2026-12-15. Applies the form rule of [Decision 0142](./0142-bot-materials-rules-memory-skills-and-form-rule.md) to the Settings dialog. Builds on [Decision 0055](./0055-desktop-macos-native-style.md) (macOS controls), [Decision 0134](./0134-light-palette-grouped-surfaces-and-airy-chat.md) (`surface-group` sections, no icon tiles) and [Decision 0137](./0137-bot-home-card-and-settings-forms.md) (labels, value rows, confirmed deletes). Boards first; the code follows after the owner's review.

> Updated 2026-12-22 by [Decision 0170](./0170-one-primary-button-color.md): on Desktop and Web the primary button is filled with `fill-primary`, not `accent`.

## Background

The owner asked for every Settings tab to feel good and read clearly. The tabs had drifted apart:

- **Two group styles.** General, Appearance, Shortcuts and Account used `surface-group` groups at rest elevation. Plan and usage, Models and the token list still used `fill-regular` with no edge, which looks dirty in light mode (0134).
- **Three section headings and three row geometries.** Headings were 12px `fg-subtle` (SettingsSection), an h3, or a hand-made heading with a status dot. Rows were 44, 48 or 60px high, with dividers inset 16px, flush, or 0.
- **Five control heights.** Buttons were 26, 28, 30 or 32px; selects 26 or 30px; inputs 28, 30, 32 or 40px. The shortcut recorder was a `radius-card` button, against 0056's capsule rule.
- **Walls of text.** The Shortcuts page opened with two generated browser-conflict paragraphs and two Option key paragraphs. New-device approval, sign-in, Models and Personal access tokens each led with a two-line explanation.
- **Wrong order.** Shortcuts showed Clipboard, Option key, Backup and restore and Test shortcut before the shortcut list, which is why people open the page.
- **No clear primary action.** The binding editor ended in five equal buttons (Remove binding, Disable shortcut, Pass to terminal, Cancel, Save binding). Restore all defaults confirmed with a plain dialog and a non-destructive "Confirm restore all". Device Revoke and "Not me, revoke" did not confirm at all.
- **General had no board.** Its code page was assembled from the Account and Appearance boards.

## Decisions

### One pattern on every tab

- **Sections.** A section is its label (13/18, weight 600, `fg`), an optional one-line description (12/16 `fg-subtle`), then one `surface-group` group (`radius-card`, `elevation-rest`). Sections are 24px apart. In the Settings dialog the label, description and footnotes sit 12px in, so they line up with row text (Bot home keeps 0142's 4px in its narrow card). A section action (Create token, Add phone, Add provider) sits on the label's row, on the right.
- **Rows.** At least 44px. Content and the hairline divider sit 12px in from both edges (`margin: 0 12px`). The title is 13/18 `fg` at regular weight; the second line is 12/16 `fg-muted` and says what the setting does (`fg-subtle` measures 4.17:1 on dark `surface-group`, below WCAG AA's 4.5:1; section descriptions and footnotes stay `fg-subtle` because they sit on the page ground). Where the effect depends on the value, the second line describes the current value (New-device approval, Option key).
- **Controls.** On/off is a Switch on the right. A choice of a value is a quiet value menu on the right (0137): Font, Option key. A one-of-few choice is a segmented control: Density, Expiration, Recording mode. Choices that are pictures keep their preview cards: Theme and Color scheme. Fields follow 0142: label above, a 30px capsule on `fill-regular` with an inset `line-well` hairline, helper below, and an error replaces the helper in `danger`. The shortcut recorder is such a field ("Combination"), and its status line is the helper. Buttons are the house Button small (26px capsule, 12/16 weight 500).
- **One primary action.** Each form has at most one accent button: Create token, Add phone, Add provider when empty, Restart to update, Upgrade, Sign in, Save binding. A fix inside a row is an accent text action: Sign in, Replace key, Add credit.
- **Explanations are one line.** A page intro is at most one line. Longer guidance goes where it is needed: next to the action it explains, behind a disclosure, or into the confirmation dialog.
- **Advanced.** Settings people rarely change, and destructive ones, go in a last section named Advanced.
- **Destructive actions confirm.** An action that removes something or someone's access confirms in an alert dialog with a `danger` button named for the action: Remove Sigo, Remove computer, Revoke device, Revoke token, Restore defaults. In the page, the opening button reads "Name...", and when it sits in a row of ordinary buttons its text is `danger`. Changes that can be undone in the same place do not confirm. This covers Remove binding, Disable shortcut and Pass to terminal (Reset action to default undoes them), deleting an expired token ([0100](./0100-personal-access-tokens-settings-section.md)), and "Not me, revoke" on a new-device notice (Restore under Revoked undoes it).
- **Focus.** Fields and buttons draw a 2px `line-focus` ring that follows their shape. Rows and menu items show keyboard focus as an inset 2px ring (0142).
- **States.** A tab that loads draws the group's shape with quiet bars, never a blank page. A load error takes the place of the list, in one row: a `danger` title, one line on what to try, and Retry.
- **Icons.** Provider marks and device and computer icons are drawn bare at about 15px, with no tiles (0134).

### Per tab

- **General** (new board `DeskSettingsGeneral`, 1440x900; `platform` desktop / web, `view` default / updateReady / attention / removeConfirm). The sections are Startup, Updates, This computer and Advanced.
  - Startup: "Start in the background at login".
  - Updates: one status row and "Download updates automatically". When an update is ready, the status row becomes the update: "Version X is ready", with Release notes and the primary Restart to update. The page no longer shows a version row and a separate update row.
  - This computer: the computer service status, whose title is the state, and its one action.
  - Advanced: Local core, with Change... or, when the core is down, Choose core and Find again; and "Remove Sigo from this computer", which confirms.
  - The local browser shows only This computer and Local core.
  - `DeskComputerService` keeps only the status row: Remove Sigo moved to Advanced. Its fix, Go online after attention or removal, is the accent action.
- **Appearance** (`DeskAppearance`). The sections are Theme, Terminal and Layout, as before, in the new pattern.
  - Font becomes a value menu.
  - Font size runs 10 to 20 px, as in code, and its line shortens to "While observing, only your view scales, not the terminal on the computer".
  - Density is a segmented control.
- **Shortcuts** (`DeskKeyboardSettings`, `TerminalOptionSettings`).
  - Order: search, the Shortcuts list, Terminal input (Copy on select, Option key), then Advanced (Test a shortcut; Backup and restore with Export, Import... and Restore defaults...).
  - The search field gets a visible label.
  - On the web the two browser-conflict paragraphs become one line, "In terminal input, N shortcuts take over browser keys. Show which". The disclosure lists key, action and browser action, then one line on what the browser always keeps. The editor no longer repeats the paragraph.
  - The row's extra line about the exit key moves into its calibration dialog; the row action reads Recalibrate.
  - The binding editor has three fields: Recording use, Recording mode (segmented) and Scope. Then the Combination field. Then one row of actions: "Other options" (a menu with Reset action to default, Remove binding, Disable shortcut and Pass to terminal), Cancel, and Save binding.
  - The Option key is a value-menu row. Its second line says what the current choice does. When left and right Option cannot be told apart, the side-specific items are disabled in the menu, and a note under them says how to enable them.
  - Restore defaults confirms with "Restore all defaults?" and a `danger` "Restore defaults".
- **Account and devices** (`DeskDevices`). Same sections.
  - My computers puts its count in the description ("3 of 3", then "phones and browsers don't use a slot"). Its footnote is one sentence.
  - New-device approval moves out of the device list into its own group under it, so the Switch does not read as one more device. Its line states what the current value does.
  - Device and computer icons lose their tiles. Status columns line up.
  - The ordinary Revoke on a device row confirms with "Revoke {device}?" and a `danger` "Revoke device". The urgent "Not me, revoke" on a new-device notice does not confirm: the owner keeps that path one click, and Restore under Revoked brings the device back (owner decision, 2026-12-15).
  - Signed out, the Get started line is one sentence. The self-hosted server address follows the field rule.
- **Plan and usage** (`DeskPlanUsage`, page title "Plan and usage" as in code).
  - The plan row's main button is the one primary action. Compare plans becomes a quiet link.
  - "What you're using" becomes Usage. The Workspaces sentence from "Good to know" becomes its description.
  - The models sentence becomes an "AI models" link row to Models.
- **Models** (`DeskModels`).
  - The intro is one line.
  - Each computer is a section whose label carries its status dot. Add provider is a quiet text action on the label's row.
  - Provider rows are 44px with a bare mark and the kind and status on one line (API key, then Key rejected).
  - The row fix is an accent text action.
  - New `view` states: loading and error.
- **Personal access tokens** (`DeskAccessTokens`).
  - The intro is one line. What a token cannot do moves into the Create dialog, merged with "treat it like a password".
  - The count is the Tokens section's description.
  - The empty card drops its generic icon.
  - The no-expiry warning takes the place of the expiry helper.
  - New `view` states: loading and error.
- **Settings nav** (`DeskSettingsNav`). "Plan" reads "Plan and usage", as in code.

## Superseded old decisions

- `SettingsSection` headings in 12px weight 600 `fg-subtle`, and `SettingsRow` titles at weight 500 with dividers inset 16px ([0055](./0055-desktop-macos-native-style.md) group spec as drawn in DeskAppearance). Superseded by the section and row pattern above.
- `fill-regular` groups in Plan and usage, Models and the token list, and icon tiles on Settings rows. Superseded by [0134](./0134-light-palette-grouped-surfaces-and-airy-chat.md), now applied.
- The Option key radio list with its explanatory paragraphs (TerminalOptionSettings), and the Shortcuts page order that put the action list last.
- The "Remove Sigo from this computer" row inside This computer (DeskComputerService). It moves to General > Advanced.
- Device Revoke without confirmation (the row's Revoke; "Not me, revoke" stays unconfirmed), and Restore all defaults confirmed by a non-destructive button.

## Corresponding check rules

- Pending check: section and row geometry, control heights and the Shortcuts order rely on Gallery baselines and design review (`design-review`) against the boards above.
- When implemented, unit tests should check that:
  - Restore defaults, Revoke device and Remove Sigo open an alert dialog whose confirm button is `destructive`;
  - the binding editor renders one accent button;
  - each Settings field has a visible `<label>` (extending `settings-field.tsx`).
