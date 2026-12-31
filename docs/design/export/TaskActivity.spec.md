<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · TaskActivity comments of a Task (TaskActivity)

- Source: [TaskActivity.dc.html](../TaskActivity.dc.html)
- Source hash: `sha256:61df6c8964f4b170`
- Page title: Component · TaskActivity comments of a Task
- Group: Shared components
- Preview size: 728 × 720
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `state` | enum | open / empty / writing / replying / mentioning / offline / refused / hover / menu / reacting / editing / attachments / long / resolved / conclusion / deleted / unread / linked / assignments / work | "open" |
| `before` | data | — | — |
| `between` | data | — | — |
| `after` | data | — | — |
| `placed` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=assignments | desktop | partial | 1 |
| state=work | desktop | partial | 1 |
| state=assignments | web | partial | 1 |
| state=open / empty / offline | desktop | partial | 1 |
| state=writing | desktop | partial | 3 |
| state=replying | desktop | partial | 1 |
| state=refused | desktop | partial | 1 |
| state=resolved / conclusion | desktop | partial | 0 |
| state=hover | desktop | partial | 0 |
| state=menu | desktop | partial | 0 |
| state=editing | desktop | partial | 1 |
| state=deleted | desktop | partial | 1 |
| state=long | desktop | partial | 2 |
| state=linked | desktop | partial | 0 |
| state=reacting | desktop | partial | 1 |
| state=mentioning | desktop | partial | 1 |
| state=attachments | desktop | partial | 0 |
| state=unread | desktop | partial | 0 |
| state=assignments / work | desktop | not-started | 0 |
| state=open / empty / offline | web | partial | 1 |
| state=writing | web | partial | 3 |
| state=replying | web | partial | 1 |
| state=refused | web | partial | 1 |
| state=resolved / conclusion | web | partial | 0 |
| state=hover | web | partial | 0 |
| state=menu | web | partial | 0 |
| state=editing | web | partial | 1 |
| state=deleted | web | partial | 1 |
| state=long | web | partial | 2 |
| state=linked | web | partial | 0 |
| state=reacting | web | partial | 1 |
| state=mentioning | web | partial | 1 |
| state=attachments | web | partial | 0 |
| state=unread | web | partial | 0 |
| state=assignments / work | web | not-started | 0 |
| state=work | web | partial | 1 |

State screenshots (run `pnpm design:render TaskActivity` into `docs/design/export/TaskActivity/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=assignments | dark | `TaskActivity/state-assignments.dark.png` |
| state=assignments | light | `TaskActivity/state-assignments.light.png` |
| state=work | dark | `TaskActivity/state-work.dark.png` |
| state=work | light | `TaskActivity/state-work.light.png` |
| state=open | dark | `TaskActivity/state-open.dark.png` |
| state=open | light | `TaskActivity/state-open.light.png` |
| state=empty | dark | `TaskActivity/state-empty.dark.png` |
| state=empty | light | `TaskActivity/state-empty.light.png` |
| state=offline | dark | `TaskActivity/state-offline.dark.png` |
| state=offline | light | `TaskActivity/state-offline.light.png` |
| state=writing | dark | `TaskActivity/state-writing.dark.png` |
| state=writing | light | `TaskActivity/state-writing.light.png` |
| state=replying | dark | `TaskActivity/state-replying.dark.png` |
| state=replying | light | `TaskActivity/state-replying.light.png` |
| state=refused | dark | `TaskActivity/state-refused.dark.png` |
| state=refused | light | `TaskActivity/state-refused.light.png` |
| state=resolved | dark | `TaskActivity/state-resolved.dark.png` |
| state=resolved | light | `TaskActivity/state-resolved.light.png` |
| state=conclusion | dark | `TaskActivity/state-conclusion.dark.png` |
| state=conclusion | light | `TaskActivity/state-conclusion.light.png` |
| state=hover | dark | `TaskActivity/state-hover.dark.png` |
| state=hover | light | `TaskActivity/state-hover.light.png` |
| state=menu | dark | `TaskActivity/state-menu.dark.png` |
| state=menu | light | `TaskActivity/state-menu.light.png` |
| state=editing | dark | `TaskActivity/state-editing.dark.png` |
| state=editing | light | `TaskActivity/state-editing.light.png` |
| state=deleted | dark | `TaskActivity/state-deleted.dark.png` |
| state=deleted | light | `TaskActivity/state-deleted.light.png` |
| state=long | dark | `TaskActivity/state-long.dark.png` |
| state=long | light | `TaskActivity/state-long.light.png` |
| state=linked | dark | `TaskActivity/state-linked.dark.png` |
| state=linked | light | `TaskActivity/state-linked.light.png` |
| state=reacting | dark | `TaskActivity/state-reacting.dark.png` |
| state=reacting | light | `TaskActivity/state-reacting.light.png` |
| state=mentioning | dark | `TaskActivity/state-mentioning.dark.png` |
| state=mentioning | light | `TaskActivity/state-mentioning.light.png` |
| state=attachments | dark | `TaskActivity/state-attachments.dark.png` |
| state=attachments | light | `TaskActivity/state-attachments.light.png` |
| state=unread | dark | `TaskActivity/state-unread.dark.png` |
| state=unread | light | `TaskActivity/state-unread.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform=desk, who={{a.who.who}}, letter={{a.who.letter}}, size=18)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{a.who.who}}, letter={{a.who.letter}}, size=18)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{m.who.who}}, letter={{m.who.letter}}, size=16)

## Token

`--accent`, `--danger`, `--elevation-composer-focus`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-regular`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--line-overlay-divider`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--surface-pane`, `--surface-pane-dim`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“Activity”
  - h2
    - “Activity”
    - button aria-pressed=“true” type=“button” title=“You hear about this Task. Press to stop” “Following”
  - each `{{rows}}` as `a`
    - if `{{a.event}}`
      - component **MarkIcon**
      - “{{a.name}}”
      - if `{{a.former}}` “(Former member)”
      - “{{a.event}}”
      - “{{a.time}}”
    - if `{{a.fresh}}`
      - div role=“separator” aria-label=“New since you were here” “New”
    - if `{{a.folded}}`
      - button aria-expanded=“false” type=“button” title=“Resolved by Leen”
        - svg
        - “{{a.name}}”
        - “{{a.folded}}”
        - “{{a.note}}”
        - svg
    - if `{{a.between}}`
      - button aria-expanded=“false” type=“button”
        - “{{a.between}}”
        - svg
    - if `{{a.gone}}`
      - “{{a.gone}}”
      - “{{a.time}}”
    - if `{{a.comment}}`
      - article aria-label=“Comment by {{a.name}}”
        - component **MarkIcon**
        - header
          - “{{a.name}}”
          - if `{{a.via}}` “{{a.via}}”
          - if `{{a.ends}}`
            - svg
            - “Conclusion”
          - if `{{a.tools}}`
            - button aria-label=“React” aria-expanded=“{{a.reactOpen}}” type=“button” title=“React”
              - svg
            - button aria-label=“More” aria-expanded=“{{a.menuOpen}}” type=“button” title=“More”
              - svg
            - if `{{a.menu}}`
              - div role=“menu” aria-label=“Comment”
                - each `{{a.menu}}` as `m`
                  - if `{{m.line}}`
                    - div role=“separator”
                  - button role=“menuitem” type=“button” “{{m.name}}”
            - if `{{a.picker}}`
              - div role=“menu” aria-label=“React”
                - each `{{a.picker}}` as `m`
                  - button role=“menuitem” aria-label=“{{m.name}}” type=“button” “{{m.emoji}}”
                - button role=“menuitem” aria-label=“All emoji” type=“button” title=“All emoji”
                  - svg
          - if `{{a.edited}}` “Edited”
          - “{{a.time}}”
        - if `{{a.paras}}`
          - each `{{a.paras}}` as `p`
            - p
              - each `{{p.segs}}` as `g` “{{g.text}}”
              - if `{{p.caret}}`
        - if `{{a.more}}`
          - button aria-expanded=“false” type=“button” “Show all”
        - if `{{a.shot}}`
          - button aria-label=“Open ipad-safari-17.png” type=“button”
        - if `{{a.file}}`
          - a
            - svg
            - “{{a.file.name}}”
            - “{{a.file.note}}”
        - if `{{a.reactions}}`
          - each `{{a.reactions}}` as `m`
            - button aria-label=“{{m.label}}” aria-pressed=“{{m.on}}” type=“button” title=“{{m.label}}”
              - “{{m.emoji}}”
              - “{{m.count}}”
        - if `{{a.edit}}`
          - div role=“textbox” aria-label=“{{a.edit.label}}”
            - each `{{a.edit.paras}}` as `p`
              - p
                - each `{{p.segs}}` as `g` “{{g.text}}”
                - if `{{p.caret}}`
          - if `{{a.edit.file}}`
            - div role=“status”
              - svg
              - “{{a.edit.file.name}}”
              - “{{a.edit.file.note}}”
          - if `{{a.edit.foot}}`
            - button aria-label=“Attach a file” type=“button” title=“Attach a file”
              - svg
            - each `{{a.edit.buttons}}` as `b`
              - button type=“button”
                - “{{b.name}}”
                - if `{{b.key}}` “{{b.key}}”
          - if `{{a.edit.problem}}`
            - p role=“alert” “{{a.edit.problem}}”
    - if `{{a.reply}}`
      - button type=“button” “{{a.reply}}”
    - if `{{a.composer}}`
      - div role=“textbox” aria-label=“{{a.composer.label}}”
        - each `{{a.composer.paras}}` as `p`
          - p
            - each `{{p.segs}}` as `g` “{{g.text}}”
            - if `{{p.caret}}`
      - if `{{a.composer.file}}`
        - div role=“status”
          - svg
          - “{{a.composer.file.name}}”
          - “{{a.composer.file.note}}”
      - if `{{a.composer.foot}}`
        - button aria-label=“Attach a file” type=“button” title=“Attach a file”
          - svg
        - each `{{a.composer.buttons}}` as `b`
          - button type=“button”
            - “{{b.name}}”
            - if `{{b.key}}` “{{b.key}}”
      - if `{{a.composer.problem}}`
        - p role=“alert” “{{a.composer.problem}}”
      - if `{{people}}`
        - div role=“listbox” aria-label=“People”
          - each `{{people}}` as `m`
            - button role=“option” aria-selected=“{{m.on}}” type=“button”
              - component **MarkIcon**
              - “{{m.name}}”
              - “{{m.note}}”
  - div role=“textbox” aria-label=“{{page.label}}”
    - each `{{page.paras}}` as `p`
      - p
        - each `{{p.segs}}` as `g` “{{g.text}}”
        - if `{{p.caret}}`
  - if `{{page.file}}`
    - div role=“status”
      - svg
      - “{{page.file.name}}”
      - “{{page.file.note}}”
  - if `{{page.foot}}`
    - button aria-label=“Attach a file” type=“button” title=“Attach a file”
      - svg
    - each `{{page.buttons}}` as `b`
      - button type=“button”
        - “{{b.name}}”
        - if `{{b.key}}` “{{b.key}}”
  - if `{{page.problem}}`
    - p role=“alert” “{{page.problem}}”
- if `{{toast}}`
  - div role=“status”
    - “{{toast}}”
    - button type=“button”
      - “Undo”
      - kbd “⌘Z”
    - button aria-label=“Close message” type=“button”
      - svg

## Copy

### Template

- “Activity”
- “You hear about this Task. Press to stop”
- “Following”
- “(Former member)”
- “New since you were here”
- “New”
- “Resolved by Leen”
- “Comment by {{a.name}}”
- “Written by Codex for {{a.name}}”
- “Conclusion”
- “React”
- “More”
- “Comment”
- “All emoji”
- “Edited 5 minutes ago”
- “Edited”
- “Show all”
- “Open ipad-safari-17.png”
- “Attach a file”
- “People”
- “Undo”
- “⌘Z”
- “Close message”

### Script (default data and state-switched copy)

- “Meta+Enter”
- “Cancel”
- “Comment”
- “You”
- “Leave a reply…”
- “Only Safari 17 is affected. Keep Chrome and Firefox unchanged.”
- “The WebKit trace shows why: the click is lost while the address form closes. `pointerup` arrives every time.”
- “Edit”
- “Copy link”
- “Copy text”
- “Resolve with this reply”
- “Delete”
- “Thumbs up”
- “Heart”
- “Done”
- “Fine”
- “Thanks”
- “Looking”
- “Can you @”
- “I can test it on an iPad this afternoon.”
- “Reply”
- “Mei”
- “Resolved, 3 replies”
- “Leen”
- “Safari 17.0 and 17.2 fail, 17.1 works. We fix all of 17.”
- “Comment deleted”
- “Confirmed on 17.2 as well. 17.1 is fine.”
- “Good. I will ship it with the refund flow in PAY-39.”
- “Noor”
- “- The address form is open when the button is pressed”
- “- The card was saved before, or belongs to a company”
- “- The keyboard of the iPad is on the screen”
- “- Waiting for two seconds and pressing again helps”
- “- Private windows make no difference”
- “- It happens with and without a content blocker”
- “Former member”
- “This is what a customer sees on an iPad. The trace is from the same session.”
- “via Codex”
- “Edit comment”
- “Save”
- “@zio-314 does that settle it for you?”
- “Sends when you are online”
- “created the Task”
- “Dec 12”
- “assigned it to themselves”
- “left Payments, so the Task is unassigned”
- “Dec 15”
- “assigned it to Sam”
- “Dec 16”
- “Sam”
- “became a Guest, so the Task is unassigned”
- “Dec 18”
- “assigned it to Leen”
- “unassigned Leen”
- “assigned it to yourself”
- “made a change that this version of Sigo cannot show”
- “Claude Code”
- “started on Leen’s MacBook”
- “could not finish on Leen’s MacBook”
- “ended on Leen’s MacBook without a report”
- “was ended on Leen’s MacBook by Leen”
- “assigned it to Ken”
- “ended on Leen’s MacBook because the Task went to Ken”
- “Codex”
- “started on Ken’s MacBook”
- “finished on Ken’s MacBook”
- “created the Task from Issue #88”
- “Dec 19”
- “Add a comment”
- “- iPhone, with the address form open”
- “- iPad, with a keyboard”
- “Uploading 64%”
- “I will test it on an iPad this afternoon.”
- “Not posted. Sigo could not save it. Your text is still here.”
- “Ana”
- “Ken”
- “Guest”
