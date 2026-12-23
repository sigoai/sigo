<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Project (DeskProjectDetail)

- Source: [DeskProjectDetail.dc.html](../DeskProjectDetail.dc.html)
- Source hash: `sha256:61597d3b5be1f598`
- Page title: Desktop · Project detail
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | overview / empty / document-menu / all-done / all-done-member / deleted / guest | "overview" |
| `width` | enum | wide / narrow / small | "wide" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=overview, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=guest, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=all-done / all-done-member, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=deleted, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=overview, width=wide / narrow, platform=web | web | partial | 0 |
| state=guest, width=wide / narrow, platform=web | web | partial | 0 |
| state=all-done / all-done-member, width=wide / narrow, platform=web | web | partial | 0 |
| state=deleted, width=wide / narrow, platform=web | web | partial | 0 |
| state=empty / document-menu, platform=desktop, width=wide | desktop | not-started | 0 |
| state=empty / document-menu, platform=web, width=wide | web | not-started | 0 |
| state=overview, platform=desktop, width=small | desktop | not-started | 0 |
| state=overview, platform=web, width=small | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskProjectDetail` into `docs/design/export/DeskProjectDetail/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=overview, width=wide | dark | `DeskProjectDetail/platform-desktop__state-overview__width-wide.dark.png` |
| platform=desktop, state=overview, width=wide | light | `DeskProjectDetail/platform-desktop__state-overview__width-wide.light.png` |
| platform=desktop, state=overview, width=narrow | dark | `DeskProjectDetail/platform-desktop__state-overview__width-narrow.dark.png` |
| platform=desktop, state=overview, width=narrow | light | `DeskProjectDetail/platform-desktop__state-overview__width-narrow.light.png` |
| platform=desktop, state=guest, width=wide | dark | `DeskProjectDetail/platform-desktop__state-guest__width-wide.dark.png` |
| platform=desktop, state=guest, width=wide | light | `DeskProjectDetail/platform-desktop__state-guest__width-wide.light.png` |
| platform=desktop, state=guest, width=narrow | dark | `DeskProjectDetail/platform-desktop__state-guest__width-narrow.dark.png` |
| platform=desktop, state=guest, width=narrow | light | `DeskProjectDetail/platform-desktop__state-guest__width-narrow.light.png` |
| platform=desktop, state=all-done, width=wide | dark | `DeskProjectDetail/platform-desktop__state-all-done__width-wide.dark.png` |
| platform=desktop, state=all-done, width=wide | light | `DeskProjectDetail/platform-desktop__state-all-done__width-wide.light.png` |
| platform=desktop, state=all-done, width=narrow | dark | `DeskProjectDetail/platform-desktop__state-all-done__width-narrow.dark.png` |
| platform=desktop, state=all-done, width=narrow | light | `DeskProjectDetail/platform-desktop__state-all-done__width-narrow.light.png` |
| platform=desktop, state=all-done-member, width=wide | dark | `DeskProjectDetail/platform-desktop__state-all-done-member__width-wide.dark.png` |
| platform=desktop, state=all-done-member, width=wide | light | `DeskProjectDetail/platform-desktop__state-all-done-member__width-wide.light.png` |
| platform=desktop, state=all-done-member, width=narrow | dark | `DeskProjectDetail/platform-desktop__state-all-done-member__width-narrow.dark.png` |
| platform=desktop, state=all-done-member, width=narrow | light | `DeskProjectDetail/platform-desktop__state-all-done-member__width-narrow.light.png` |
| platform=desktop, state=deleted, width=wide | dark | `DeskProjectDetail/platform-desktop__state-deleted__width-wide.dark.png` |
| platform=desktop, state=deleted, width=wide | light | `DeskProjectDetail/platform-desktop__state-deleted__width-wide.light.png` |
| platform=desktop, state=deleted, width=narrow | dark | `DeskProjectDetail/platform-desktop__state-deleted__width-narrow.dark.png` |
| platform=desktop, state=deleted, width=narrow | light | `DeskProjectDetail/platform-desktop__state-deleted__width-narrow.light.png` |
| platform=web, state=overview, width=wide | dark | `DeskProjectDetail/platform-web__state-overview__width-wide.dark.png` |
| platform=web, state=overview, width=wide | light | `DeskProjectDetail/platform-web__state-overview__width-wide.light.png` |
| platform=web, state=overview, width=narrow | dark | `DeskProjectDetail/platform-web__state-overview__width-narrow.dark.png` |
| platform=web, state=overview, width=narrow | light | `DeskProjectDetail/platform-web__state-overview__width-narrow.light.png` |
| platform=web, state=guest, width=wide | dark | `DeskProjectDetail/platform-web__state-guest__width-wide.dark.png` |
| platform=web, state=guest, width=wide | light | `DeskProjectDetail/platform-web__state-guest__width-wide.light.png` |
| platform=web, state=guest, width=narrow | dark | `DeskProjectDetail/platform-web__state-guest__width-narrow.dark.png` |
| platform=web, state=guest, width=narrow | light | `DeskProjectDetail/platform-web__state-guest__width-narrow.light.png` |
| platform=web, state=all-done, width=wide | dark | `DeskProjectDetail/platform-web__state-all-done__width-wide.dark.png` |
| platform=web, state=all-done, width=wide | light | `DeskProjectDetail/platform-web__state-all-done__width-wide.light.png` |
| platform=web, state=all-done, width=narrow | dark | `DeskProjectDetail/platform-web__state-all-done__width-narrow.dark.png` |
| platform=web, state=all-done, width=narrow | light | `DeskProjectDetail/platform-web__state-all-done__width-narrow.light.png` |
| platform=web, state=all-done-member, width=wide | dark | `DeskProjectDetail/platform-web__state-all-done-member__width-wide.dark.png` |
| platform=web, state=all-done-member, width=wide | light | `DeskProjectDetail/platform-web__state-all-done-member__width-wide.light.png` |
| platform=web, state=all-done-member, width=narrow | dark | `DeskProjectDetail/platform-web__state-all-done-member__width-narrow.dark.png` |
| platform=web, state=all-done-member, width=narrow | light | `DeskProjectDetail/platform-web__state-all-done-member__width-narrow.light.png` |
| platform=web, state=deleted, width=wide | dark | `DeskProjectDetail/platform-web__state-deleted__width-wide.dark.png` |
| platform=web, state=deleted, width=wide | light | `DeskProjectDetail/platform-web__state-deleted__width-wide.light.png` |
| platform=web, state=deleted, width=narrow | dark | `DeskProjectDetail/platform-web__state-deleted__width-narrow.dark.png` |
| platform=web, state=deleted, width=narrow | light | `DeskProjectDetail/platform-web__state-deleted__width-narrow.light.png` |
| platform=desktop, state=empty, width=wide | dark | `DeskProjectDetail/platform-desktop__state-empty__width-wide.dark.png` |
| platform=desktop, state=empty, width=wide | light | `DeskProjectDetail/platform-desktop__state-empty__width-wide.light.png` |
| platform=desktop, state=document-menu, width=wide | dark | `DeskProjectDetail/platform-desktop__state-document-menu__width-wide.dark.png` |
| platform=desktop, state=document-menu, width=wide | light | `DeskProjectDetail/platform-desktop__state-document-menu__width-wide.light.png` |
| platform=web, state=empty, width=wide | dark | `DeskProjectDetail/platform-web__state-empty__width-wide.dark.png` |
| platform=web, state=empty, width=wide | light | `DeskProjectDetail/platform-web__state-empty__width-wide.light.png` |
| platform=web, state=document-menu, width=wide | dark | `DeskProjectDetail/platform-web__state-document-menu__width-wide.dark.png` |
| platform=web, state=document-menu, width=wide | light | `DeskProjectDetail/platform-web__state-document-menu__width-wide.light.png` |
| platform=desktop, state=overview, width=small | dark | `DeskProjectDetail/platform-desktop__state-overview__width-small.dark.png` |
| platform=desktop, state=overview, width=small | light | `DeskProjectDetail/platform-desktop__state-overview__width-small.light.png` |
| platform=web, state=overview, width=small | dark | `DeskProjectDetail/platform-web__state-overview__width-small.dark.png` |
| platform=web, state=overview, width=small | light | `DeskProjectDetail/platform-web__state-overview__width-small.light.png` |

## Shared components

- **DeskShell** (width={{shellWidth}}, theme={{theme}}, platform={{platform}}, bots=populated, workspaces=shared, workspaces-active=true, inbox={{inbox}})
- **MarkIcon** (theme={{theme}}, platform=desk, who={{f.who.who}}, letter={{f.who.letter}}, size=18)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{r.bot.who}}, letter={{r.bot.letter}}, size=18)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{r.owner.who}}, letter={{r.owner.letter}}, size=18)
- **StateMark** (theme={{theme}}, state=working)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{a.who.who}}, letter={{a.who.letter}}, size=18)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{f.who.who}}, letter={{f.who.letter}}, size=18)

## Token

`--elevation-composer`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-`, `--fg-subtle`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--font-sans`, `--line`, `--line-hair`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--status-attention`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`, `--tile-`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- main aria-label=“{{name}}”
  - header
    - button aria-label=“All Projects of Payments” type=“button”
      - svg
      - “Projects”
    - “/”
    - “{{name}}”
    - if `{{page}}`
      - button aria-label=“More” type=“button”
        - svg
  - if `{{page}}`
    - h1
      - svg
      - “{{name}}”
    - p “{{about}}”
    - if `{{line}}`
      - each `{{line}}` as `f`
        - if `{{f.s}}`
          - svg
        - if `{{f.who}}`
          - component **MarkIcon**
        - “{{f.value}}”
    - each `{{brief}}` as `b`
      - p
        - “{{b.head}}”
        - “{{b.text}}”
    - if `{{noBrief}}`
      - p “Write a brief: the goal, what to know, and what is left out. Bots read it before every Task.”
    - if `{{tasks}}`
      - section aria-label=“Tasks”
        - h2
          - “Tasks”
          - “{{tasks.done}}”
          - button type=“button” “Open in Tasks”
          - if `{{canEdit}}`
            - button aria-label=“New Task in {{name}}” type=“button” title=“New Task”
              - svg
        - ul
          - each `{{tasks.rows}}` as `r`
            - li
              - a aria-label=“{{r.key}} {{r.name}}” → DeskTaskDetail
              - svg
              - “{{r.key}}”
              - “{{r.name}}”
              - “{{r.due}}”
              - if `{{r.bot}}`
                - component **MarkIcon**
              - if `{{r.owner}}`
                - component **MarkIcon**
              - if `{{r.asks}}`
                - span role=“img” aria-label=“Needs you” title=“Needs you”
              - if `{{r.runs}}`
                - component **StateMark**
        - button aria-expanded=“false” type=“button”
          - “{{tasks.rest}}”
          - svg
    - if `{{docs}}`
      - section aria-label=“Documents”
        - h2
          - “Documents”
          - if `{{canEdit}}`
            - button aria-label=“Add a Document” aria-expanded=“{{addOpen}}” type=“button”
              - svg
            - if `{{adding}}`
              - div role=“menu” aria-label=“Add a Document”
                - button role=“menuitem” type=“button” “New Document”
                - button role=“menuitem” type=“button” “Add an existing one…”
        - ul
          - each `{{docs}}` as `d`
            - li
              - a aria-label=“{{d.name}}” → DeskWorkspaceDocuments
              - svg
              - “{{d.name}}”
              - “{{d.by}}”
    - section aria-label=“Activity”
      - h2 “Activity”
      - each `{{activity}}` as `a`
        - component **MarkIcon**
        - “{{a.who.name}}”
        - “{{a.did}}”
        - “{{a.time}}”
    - if `{{next}}`
      - section aria-label=“Next step”
        - h2 “{{next.title}}”
        - p “{{next.text}}”
        - button type=“button”
          - “{{next.button}}”
          - if `{{next.keys}}` “⌘⏎”
    - if `{{facts}}`
      - aside aria-label=“Facts”
        - each `{{facts}}` as `f`
          - “{{f.name}}”
          - button aria-label=“{{f.name}}: {{f.value}}” type=“button”
            - if `{{f.s}}`
              - svg
            - if `{{f.who}}`
              - component **MarkIcon**
            - “{{f.value}}”
  - if `{{gone}}`
    - section aria-label=“Payments v2 was deleted”
      - h1 “Payments v2 was deleted”
      - p “Mei deleted it on Dec 22. Its Tasks and Documents are still there. It can be restored until Jan 21.”
      - button type=“button” “Restore”

## Copy

### Template

- “All Projects of Payments”
- “Projects”
- “/”
- “More”
- “Write a brief: the goal, what to know, and what is left out. Bots read it before every Task.”
- “Tasks”
- “Open in Tasks”
- “New Task in {{name}}”
- “New Task”
- “Needs you”
- “Documents”
- “Add a Document”
- “New Document”
- “Add an existing one…”
- “Activity”
- “Next step”
- “⌘⏎”
- “Facts”
- “{{f.name}}: {{f.value}}”
- “Payments v2 was deleted”
- “Mei deleted it on Dec 22. Its Tasks and Documents are still there. It can be restored until Jan 21.”
- “Restore”

### Script (default data and state-switched copy)

- “M”
- “0Z”
- “M8 8L8”
- “A”
- “Z”
- “Backlog”
- “Planned”
- “Next up”
- “In progress”
- “In review”
- “Changes requested”
- “Staging”
- “Accepted”
- “Canceled”
- “Duplicate”
- “M5.2 8.3l1.9 1.9 3.7-4.1”
- “M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2”
- “You”
- “Sentry on-call”
- “PR acceptance”
- “M2.500 4.500h11v7h-11zM2.500 7h11”
- “M9 1.750L4 9h4l-1 5.250L12 7H8z”
- “M8 2l5 2v4c0 3-2 5-5 6-3-1-5-3-5-6V4z”
- “M4 1.750h5l3 3v9.500H4zM9 1.750v3h3”
- “M4 14V2.500M4 3h8l-2 2.750L12 8.500H4”
- “M3 4h10M3 8h10M3 12h10”
- “PAY-”
- “Show 3-D Secure errors next to the card field”
- “Mei”
- “Fix Safari pay click”
- “Iris”
- “Dec 29”
- “Safari checkout fixes”
- “Refund flow for partial captures”
- “Leen”
- “Apple Pay on web checkout”
- “Jan 8”
- “Safari 16 Apple Pay sheet fallback”
- “Saved cards for returning customers”
- “Add”
- “Status”
- “Lead”
- “Target”
- “Jan 16”
- “Works in”
- “Fix Safari pay click waits for your review”
- “Iris finished it 18 minutes ago.”
- “Review PAY-41”
- “Add the first Task”
- “Say what has to be done first. You can hand it off at once.”
- “New Task”
- “All 14 Tasks are done”
- “Finishing takes the Project off the open list. You can open it again.”
- “Finish Project”
- “Leen leads this Project and can finish it.”
- “Remind Leen”
- “Add an index to the orders table”
- “Tap to Pay”
- “Payments v2”
- “Shops take cards on an iPhone, without a reader”
- “All card payments run on the new ledger”
- “Goal.”
- “Every card payment settles through the new ledger, and European cards pass 3-D Secure without a second redirect. The old checkout is switched off on January 16.”
- “Good to know.”
- “Write to the ledger only through its client, never to a balance. Apple Pay stays on the old path until PAY-46 is done.”
- “Left out.”
- “Refunds and disputes stay on the old ledger for now.”
- “Show 7 more”
- “Show 7 finished”
- “Checkout runbook”
- “Mei, 5m”
- “Refund policy”
- “Leen, Dec 18”
- “Incident log”
- “zio-314, Dec 9”
- “created the Project”
- “accepted PAY-48”
- “finished PAY-41”
- “added acme/ledger”
- “took the lead from zio-314”
- “gave the lead to zio-314”
- “Dec 14”
- “Nov 28”
- “Meta+Enter”
