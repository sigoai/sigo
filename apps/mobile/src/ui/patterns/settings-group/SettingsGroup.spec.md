---
component: apps/mobile/src/ui/patterns/settings-group/SettingsGroup.tsx#SettingsGroup
---

# SettingsGroup

Rows of settings that belong together, on a page or on a sheet. It has no board of its own; [IOSBotChatApps](../../../../../../docs/design/IOSBotChatApps.dc.html) shows it with every part (design decision [0226](../../../../../../docs/design/decisions/0226-lark-as-a-chat-app.md)).

## Structure

- `title` (`text-title`, semibold) or `caption` (`text-label`, semibold, `fg-muted`) above the card.
- `note`: between the caption and the card, for what is true of the whole group. It brings its own words, padding and press, such as `Allow in Lark` above the allowed groups.
- Card: the rows. The last `SettingsRow` loses its divider by itself.
- `footer` (`text-label`, `fg-subtle`) under the card.

## Variants

- `onSheet`: the card takes the radius of a list and the ground for a sheet.
- `fill`: the group takes the height that is left.

## States

None. A row has its own states.

## Props mapping

No board state attributes; code entry points are listed below.

| Slot    | Code       | Notes                                                |
| ------- | ---------- | ---------------------------------------------------- |
| Heading | `title`    | Any node                                             |
| Caption | `caption`  | Text                                                 |
| Note    | `note`     | Any node; nothing is drawn around it                 |
| Rows    | `children` | `SettingsRow`, or any node with a divider of its own |
| Footer  | `footer`   | Text                                                 |

## Tokens

- `fg`: the title
- `fg-muted`: the caption
- `fg-subtle`: the footer

## Accessibility

Read from top to bottom, so the note comes before the rows that it is about.

## Do not

- Do not put an alert with a colored bar into `note`; it is a sentence and one press.
- Do not say in `footer` what somebody has to know before they read the rows. That is a `note`.

## Deviations

None.
