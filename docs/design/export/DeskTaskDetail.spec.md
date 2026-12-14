<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Task detail (DeskTaskDetail)

- Source: [DeskTaskDetail.dc.html](../DeskTaskDetail.dc.html)
- Source hash: `sha256:42bf081760977c2d`
- Page title: Desktop · Task detail
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | planned / blocked / running / parent / failed / reviewer / teammate / changes / accepted / offline / menu / deleted / co-editing / owner-cleared / guest / history / slash / uploading / project / project-menu / sub-task | "reviewer" |
| `width` | enum | wide / narrow | "wide" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=project / project-menu / sub-task, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=project / project-menu / sub-task, width=wide / narrow, platform=web | web | partial | 0 |
| state=planned / blocked / running / parent / failed / reviewer / teammate / changes / accepted / offline / menu, platform=desktop, width=wide | desktop | partial | 1 |
| state=planned / blocked / running / parent / failed / reviewer / teammate / changes / accepted / offline / menu, platform=web, width=wide | web | partial | 1 |
| state=deleted / owner-cleared / guest, platform=desktop, width=wide | desktop | partial | 1 |
| state=co-editing / history / slash / uploading, platform=desktop, width=wide | desktop | implemented | 1 |
| state=deleted / owner-cleared / guest, platform=web, width=wide | web | partial | 1 |
| state=co-editing / history / slash / uploading, platform=web, width=wide | web | implemented | 1 |
| state=reviewer / running / planned, platform=desktop, width=narrow | desktop | partial | 1 |

State screenshots (run `pnpm design:render DeskTaskDetail` into `docs/design/export/DeskTaskDetail/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=project, width=wide | dark | `DeskTaskDetail/platform-desktop__state-project__width-wide.dark.png` |
| platform=desktop, state=project, width=wide | light | `DeskTaskDetail/platform-desktop__state-project__width-wide.light.png` |
| platform=desktop, state=project, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-project__width-narrow.dark.png` |
| platform=desktop, state=project, width=narrow | light | `DeskTaskDetail/platform-desktop__state-project__width-narrow.light.png` |
| platform=desktop, state=project-menu, width=wide | dark | `DeskTaskDetail/platform-desktop__state-project-menu__width-wide.dark.png` |
| platform=desktop, state=project-menu, width=wide | light | `DeskTaskDetail/platform-desktop__state-project-menu__width-wide.light.png` |
| platform=desktop, state=project-menu, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-project-menu__width-narrow.dark.png` |
| platform=desktop, state=project-menu, width=narrow | light | `DeskTaskDetail/platform-desktop__state-project-menu__width-narrow.light.png` |
| platform=desktop, state=sub-task, width=wide | dark | `DeskTaskDetail/platform-desktop__state-sub-task__width-wide.dark.png` |
| platform=desktop, state=sub-task, width=wide | light | `DeskTaskDetail/platform-desktop__state-sub-task__width-wide.light.png` |
| platform=desktop, state=sub-task, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-sub-task__width-narrow.dark.png` |
| platform=desktop, state=sub-task, width=narrow | light | `DeskTaskDetail/platform-desktop__state-sub-task__width-narrow.light.png` |
| platform=web, state=project, width=wide | dark | `DeskTaskDetail/platform-web__state-project__width-wide.dark.png` |
| platform=web, state=project, width=wide | light | `DeskTaskDetail/platform-web__state-project__width-wide.light.png` |
| platform=web, state=project, width=narrow | dark | `DeskTaskDetail/platform-web__state-project__width-narrow.dark.png` |
| platform=web, state=project, width=narrow | light | `DeskTaskDetail/platform-web__state-project__width-narrow.light.png` |
| platform=web, state=project-menu, width=wide | dark | `DeskTaskDetail/platform-web__state-project-menu__width-wide.dark.png` |
| platform=web, state=project-menu, width=wide | light | `DeskTaskDetail/platform-web__state-project-menu__width-wide.light.png` |
| platform=web, state=project-menu, width=narrow | dark | `DeskTaskDetail/platform-web__state-project-menu__width-narrow.dark.png` |
| platform=web, state=project-menu, width=narrow | light | `DeskTaskDetail/platform-web__state-project-menu__width-narrow.light.png` |
| platform=web, state=sub-task, width=wide | dark | `DeskTaskDetail/platform-web__state-sub-task__width-wide.dark.png` |
| platform=web, state=sub-task, width=wide | light | `DeskTaskDetail/platform-web__state-sub-task__width-wide.light.png` |
| platform=web, state=sub-task, width=narrow | dark | `DeskTaskDetail/platform-web__state-sub-task__width-narrow.dark.png` |
| platform=web, state=sub-task, width=narrow | light | `DeskTaskDetail/platform-web__state-sub-task__width-narrow.light.png` |
| platform=desktop, state=planned, width=wide | dark | `DeskTaskDetail/platform-desktop__state-planned__width-wide.dark.png` |
| platform=desktop, state=planned, width=wide | light | `DeskTaskDetail/platform-desktop__state-planned__width-wide.light.png` |
| platform=desktop, state=blocked, width=wide | dark | `DeskTaskDetail/platform-desktop__state-blocked__width-wide.dark.png` |
| platform=desktop, state=blocked, width=wide | light | `DeskTaskDetail/platform-desktop__state-blocked__width-wide.light.png` |
| platform=desktop, state=running, width=wide | dark | `DeskTaskDetail/platform-desktop__state-running__width-wide.dark.png` |
| platform=desktop, state=running, width=wide | light | `DeskTaskDetail/platform-desktop__state-running__width-wide.light.png` |
| platform=desktop, state=parent, width=wide | dark | `DeskTaskDetail/platform-desktop__state-parent__width-wide.dark.png` |
| platform=desktop, state=parent, width=wide | light | `DeskTaskDetail/platform-desktop__state-parent__width-wide.light.png` |
| platform=desktop, state=failed, width=wide | dark | `DeskTaskDetail/platform-desktop__state-failed__width-wide.dark.png` |
| platform=desktop, state=failed, width=wide | light | `DeskTaskDetail/platform-desktop__state-failed__width-wide.light.png` |
| platform=desktop, state=reviewer, width=wide | dark | `DeskTaskDetail/platform-desktop__state-reviewer__width-wide.dark.png` |
| platform=desktop, state=reviewer, width=wide | light | `DeskTaskDetail/platform-desktop__state-reviewer__width-wide.light.png` |
| platform=desktop, state=teammate, width=wide | dark | `DeskTaskDetail/platform-desktop__state-teammate__width-wide.dark.png` |
| platform=desktop, state=teammate, width=wide | light | `DeskTaskDetail/platform-desktop__state-teammate__width-wide.light.png` |
| platform=desktop, state=changes, width=wide | dark | `DeskTaskDetail/platform-desktop__state-changes__width-wide.dark.png` |
| platform=desktop, state=changes, width=wide | light | `DeskTaskDetail/platform-desktop__state-changes__width-wide.light.png` |
| platform=desktop, state=accepted, width=wide | dark | `DeskTaskDetail/platform-desktop__state-accepted__width-wide.dark.png` |
| platform=desktop, state=accepted, width=wide | light | `DeskTaskDetail/platform-desktop__state-accepted__width-wide.light.png` |
| platform=desktop, state=offline, width=wide | dark | `DeskTaskDetail/platform-desktop__state-offline__width-wide.dark.png` |
| platform=desktop, state=offline, width=wide | light | `DeskTaskDetail/platform-desktop__state-offline__width-wide.light.png` |
| platform=desktop, state=menu, width=wide | dark | `DeskTaskDetail/platform-desktop__state-menu__width-wide.dark.png` |
| platform=desktop, state=menu, width=wide | light | `DeskTaskDetail/platform-desktop__state-menu__width-wide.light.png` |
| platform=web, state=planned, width=wide | dark | `DeskTaskDetail/platform-web__state-planned__width-wide.dark.png` |
| platform=web, state=planned, width=wide | light | `DeskTaskDetail/platform-web__state-planned__width-wide.light.png` |
| platform=web, state=blocked, width=wide | dark | `DeskTaskDetail/platform-web__state-blocked__width-wide.dark.png` |
| platform=web, state=blocked, width=wide | light | `DeskTaskDetail/platform-web__state-blocked__width-wide.light.png` |
| platform=web, state=running, width=wide | dark | `DeskTaskDetail/platform-web__state-running__width-wide.dark.png` |
| platform=web, state=running, width=wide | light | `DeskTaskDetail/platform-web__state-running__width-wide.light.png` |
| platform=web, state=parent, width=wide | dark | `DeskTaskDetail/platform-web__state-parent__width-wide.dark.png` |
| platform=web, state=parent, width=wide | light | `DeskTaskDetail/platform-web__state-parent__width-wide.light.png` |
| platform=web, state=failed, width=wide | dark | `DeskTaskDetail/platform-web__state-failed__width-wide.dark.png` |
| platform=web, state=failed, width=wide | light | `DeskTaskDetail/platform-web__state-failed__width-wide.light.png` |
| platform=web, state=reviewer, width=wide | dark | `DeskTaskDetail/platform-web__state-reviewer__width-wide.dark.png` |
| platform=web, state=reviewer, width=wide | light | `DeskTaskDetail/platform-web__state-reviewer__width-wide.light.png` |
| platform=web, state=teammate, width=wide | dark | `DeskTaskDetail/platform-web__state-teammate__width-wide.dark.png` |
| platform=web, state=teammate, width=wide | light | `DeskTaskDetail/platform-web__state-teammate__width-wide.light.png` |
| platform=web, state=changes, width=wide | dark | `DeskTaskDetail/platform-web__state-changes__width-wide.dark.png` |
| platform=web, state=changes, width=wide | light | `DeskTaskDetail/platform-web__state-changes__width-wide.light.png` |
| platform=web, state=accepted, width=wide | dark | `DeskTaskDetail/platform-web__state-accepted__width-wide.dark.png` |
| platform=web, state=accepted, width=wide | light | `DeskTaskDetail/platform-web__state-accepted__width-wide.light.png` |
| platform=web, state=offline, width=wide | dark | `DeskTaskDetail/platform-web__state-offline__width-wide.dark.png` |
| platform=web, state=offline, width=wide | light | `DeskTaskDetail/platform-web__state-offline__width-wide.light.png` |
| platform=web, state=menu, width=wide | dark | `DeskTaskDetail/platform-web__state-menu__width-wide.dark.png` |
| platform=web, state=menu, width=wide | light | `DeskTaskDetail/platform-web__state-menu__width-wide.light.png` |
| platform=desktop, state=deleted, width=wide | dark | `DeskTaskDetail/platform-desktop__state-deleted__width-wide.dark.png` |
| platform=desktop, state=deleted, width=wide | light | `DeskTaskDetail/platform-desktop__state-deleted__width-wide.light.png` |
| platform=desktop, state=owner-cleared, width=wide | dark | `DeskTaskDetail/platform-desktop__state-owner-cleared__width-wide.dark.png` |
| platform=desktop, state=owner-cleared, width=wide | light | `DeskTaskDetail/platform-desktop__state-owner-cleared__width-wide.light.png` |
| platform=desktop, state=guest, width=wide | dark | `DeskTaskDetail/platform-desktop__state-guest__width-wide.dark.png` |
| platform=desktop, state=guest, width=wide | light | `DeskTaskDetail/platform-desktop__state-guest__width-wide.light.png` |
| platform=desktop, state=co-editing, width=wide | dark | `DeskTaskDetail/platform-desktop__state-co-editing__width-wide.dark.png` |
| platform=desktop, state=co-editing, width=wide | light | `DeskTaskDetail/platform-desktop__state-co-editing__width-wide.light.png` |
| platform=desktop, state=history, width=wide | dark | `DeskTaskDetail/platform-desktop__state-history__width-wide.dark.png` |
| platform=desktop, state=history, width=wide | light | `DeskTaskDetail/platform-desktop__state-history__width-wide.light.png` |
| platform=desktop, state=slash, width=wide | dark | `DeskTaskDetail/platform-desktop__state-slash__width-wide.dark.png` |
| platform=desktop, state=slash, width=wide | light | `DeskTaskDetail/platform-desktop__state-slash__width-wide.light.png` |
| platform=desktop, state=uploading, width=wide | dark | `DeskTaskDetail/platform-desktop__state-uploading__width-wide.dark.png` |
| platform=desktop, state=uploading, width=wide | light | `DeskTaskDetail/platform-desktop__state-uploading__width-wide.light.png` |
| platform=web, state=deleted, width=wide | dark | `DeskTaskDetail/platform-web__state-deleted__width-wide.dark.png` |
| platform=web, state=deleted, width=wide | light | `DeskTaskDetail/platform-web__state-deleted__width-wide.light.png` |
| platform=web, state=owner-cleared, width=wide | dark | `DeskTaskDetail/platform-web__state-owner-cleared__width-wide.dark.png` |
| platform=web, state=owner-cleared, width=wide | light | `DeskTaskDetail/platform-web__state-owner-cleared__width-wide.light.png` |
| platform=web, state=guest, width=wide | dark | `DeskTaskDetail/platform-web__state-guest__width-wide.dark.png` |
| platform=web, state=guest, width=wide | light | `DeskTaskDetail/platform-web__state-guest__width-wide.light.png` |
| platform=web, state=co-editing, width=wide | dark | `DeskTaskDetail/platform-web__state-co-editing__width-wide.dark.png` |
| platform=web, state=co-editing, width=wide | light | `DeskTaskDetail/platform-web__state-co-editing__width-wide.light.png` |
| platform=web, state=history, width=wide | dark | `DeskTaskDetail/platform-web__state-history__width-wide.dark.png` |
| platform=web, state=history, width=wide | light | `DeskTaskDetail/platform-web__state-history__width-wide.light.png` |
| platform=web, state=slash, width=wide | dark | `DeskTaskDetail/platform-web__state-slash__width-wide.dark.png` |
| platform=web, state=slash, width=wide | light | `DeskTaskDetail/platform-web__state-slash__width-wide.light.png` |
| platform=web, state=uploading, width=wide | dark | `DeskTaskDetail/platform-web__state-uploading__width-wide.dark.png` |
| platform=web, state=uploading, width=wide | light | `DeskTaskDetail/platform-web__state-uploading__width-wide.light.png` |
| platform=desktop, state=reviewer, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-reviewer__width-narrow.dark.png` |
| platform=desktop, state=reviewer, width=narrow | light | `DeskTaskDetail/platform-desktop__state-reviewer__width-narrow.light.png` |
| platform=desktop, state=running, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-running__width-narrow.dark.png` |
| platform=desktop, state=running, width=narrow | light | `DeskTaskDetail/platform-desktop__state-running__width-narrow.light.png` |
| platform=desktop, state=planned, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-planned__width-narrow.dark.png` |
| platform=desktop, state=planned, width=narrow | light | `DeskTaskDetail/platform-desktop__state-planned__width-narrow.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, workspaces=shared, workspaces-active=true)
- **DeskWorkspaceBar** (theme={{theme}}, platform={{platform}}, tab=tasks, menu=closed, guest={{guest}})
- **BotDecisionCard** (theme={{theme}}, platform=desk, kind=delivery, state={{cardState}}, preview=ready, viewer={{cardViewer}})

## Token

`--accent`, `--accent-dim`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-bot-5`, `--fg-disabled`, `--fg-muted`, `--fg-on-accent`, `--fg-on-popover`, `--fg-on-presence`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-regular`, `--fill-selected`, `--fill-strong`, `--font-sans`, `--label-red`, `--label-teal`, `--line-control`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--line-presence-1`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--status-active`, `--status-attention`, `--status-attention-dim`, `--status-done`, `--surface-card`, `--surface-float`, `--surface-ground`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- component **DeskWorkspaceBar**
- main aria-label=“Task PAY-41 Fix Safari pay click”
  - header
    - nav aria-label=“Breadcrumb”
      - a “{{breadcrumbTitle}}”
      - “/”
      - “PAY-41”
    - if `{{hasPrimary}}`
      - button type=“button” “{{primaryLabel}}”
    - if `{{showTask}}`
      - button aria-label=“More actions” aria-expanded=“{{menuOpen}}” type=“button”
        - svg
  - if `{{isDeleted}}`
    - section aria-label=“PAY-41 was deleted”
      - svg
      - h1 “PAY-41 was deleted”
      - p “Mei deleted Fix Safari pay click on Dec 10. You can restore it until Jan 9.”
      - button type=“button” “Restore”
  - if `{{showTask}}`
    - section aria-label=“Task”
      - h1 “Fix Safari pay click”
      - if `{{showParent}}`
        - a aria-label=“Sub-task of {{parentNumber}} Safari checkout fixes, 2 of 4 sub-tasks done”
          - “Sub-task of”
          - svg
          - “{{parentNumber}}”
          - “Safari checkout fixes”
          - svg
          - “2/4”
      - if `{{narrow}}`
        - ul aria-label=“Properties”
          - each `{{chips}}` as `p`
            - li
              - if `{{p.editable}}`
                - button aria-label=“{{p.aria}}” type=“button”
                  - if `{{p.isGlyph}}`
                    - svg
                  - if `{{p.isPriority}}`
                    - svg
                  - if `{{p.isPerson}}` “{{p.letter}}”
                  - if `{{p.isNobody}}`
                  - if `{{p.isBot}}`
                    - svg
                  - if `{{p.isLabels}}`
                    - each `{{p.labels}}` as `l`
                  - if `{{p.isLink}}`
                    - svg
                  - if `{{p.isProject}}`
                    - svg
                  - “{{p.chipText}}”
                  - if `{{p.hasChipNote}}` “{{p.chipNote}}”
              - if `{{p.readOnly}}` “{{p.aria}} {{p.chipNote}}”
      - section aria-label=“Description”
        - if `{{history}}`
          - div role=“status”
            - “Viewing revision 3 by Leen, Dec 9”
            - button type=“button” “Restore this version”
          - p “The pay button does not respond to clicks in Safari. Customers on Safari cannot pay.”
        - if `{{currentText}}`
          - p
            - “The pay button on the checkout page does not respond to clicks in”
            - “Safari 17”
            - if `{{coEditing}}`
              - span role=“img” aria-label=“Mei is editing here” “Mei”
            - “. Customers on Safari cannot complete payment.”
        - ul
          - each `{{criteria}}` as `c`
            - li
              - span role=“img” aria-label=“{{c.label}}”
                - if `{{c.done}}`
                  - svg
              - “{{c.text}}”
        - if `{{uploading}}`
          - figure aria-label=“safari-17-trace.png, uploading, 64 percent”
            - “safari-17-trace.png”
            - “Uploading 64%”
        - if `{{slashOpen}}`
          - “/”
          - “Type to filter blocks”
          - div role=“menu” aria-label=“Insert block”
            - “Blocks”
            - each `{{slashItems}}` as `i`
              - div role=“menuitem”
                - svg
                - “{{i.name}}”
                - “{{i.hint}}”
      - if `{{hasSubtasks}}`
        - section aria-label=“Sub-tasks”
          - h2 “Sub-tasks”
          - svg
          - “1/3”
          - button aria-label=“Add sub-task” type=“button”
            - svg
          - ul
            - each `{{subtasks}}` as `t`
              - li
                - svg
                - “{{t.num}}”
                - “{{t.title}}”
                - svg role=“img” aria-label=“{{t.priorityLabel}}”
                - if `{{t.isBot}}`
                  - svg role=“img” aria-label=“Delegated to Ada”
                - if `{{t.isPerson}}`
                  - span role=“img” aria-label=“Owner {{t.owner}}” “{{t.letter}}”
      - if `{{noSubtasks}}`
        - button type=“button”
          - svg
          - “Add sub-tasks”
      - section aria-label=“Activity”
        - h2 “Activity”
        - button type=“button” “Unsubscribe”
        - span role=“img” aria-label=“Subscribers: Mei, Leen, you”
          - each `{{subscribers}}` as `m` “{{m.letter}}”
        - ol
          - each `{{before}}` as `e`
            - li
              - if `{{e.isComment}}`
                - article aria-label=“Comment by {{e.actor}}”
                  - “{{e.letter}}”
                  - “{{e.actor}}”
                  - “{{e.time}}”
                  - p “{{e.body}}”
                  - each `{{e.reactions}}` as `r`
                    - button aria-label=“{{r.aria}}” aria-pressed=“{{r.mine}}” type=“button”
                      - “{{r.emoji}}”
                      - “{{r.count}}”
                  - button aria-label=“Add reaction” type=“button”
                    - svg
                  - each `{{e.replies}}` as `y`
                    - “{{y.letter}}”
                    - “{{y.actor}}”
                    - “{{y.time}}”
                    - p “{{y.body}}”
                  - div role=“textbox” aria-label=“Leave a reply”
                    - “Z”
                    - “Leave a reply…”
              - if `{{e.isLine}}`
                - if `{{e.isBot}}`
                  - svg
                - if `{{e.isPerson}}` “{{e.letter}}”
                - if `{{e.isCollapsed}}`
                  - svg
                - if `{{e.isFold}}`
                  - svg
                - if `{{e.isBlocked}}`
                  - svg
                - if `{{e.isOwnerCleared}}`
                  - svg
                - “{{e.actor}}”
                - “{{e.text}}”
                - if `{{e.isRunning}}` “Running”
                - if `{{e.hasAction}}`
                  - a “{{e.action}}”
                - “{{e.time}}”
              - if `{{e.hasBody}}`
                - p “{{e.body}}”
              - if `{{e.hasNote}}` “{{e.note}}”
        - if `{{hasCard}}`
          - component **BotDecisionCard**
        - div role=“textbox” aria-label=“Leave a comment” “Leave a comment…”
        - button aria-label=“Attach files” type=“button”
          - svg
        - button aria-label=“Comment” type=“button”
          - svg
    - if `{{showProps}}`
      - aside aria-label=“Properties”
        - each `{{props}}` as `p`
          - “{{p.label}}”
          - if `{{p.hasMain}}`
            - if `{{p.isGlyph}}`
              - svg
            - if `{{p.isPriority}}`
              - svg
            - if `{{p.isPerson}}` “{{p.letter}}”
            - if `{{p.isNobody}}`
            - if `{{p.isBot}}`
              - svg
            - if `{{p.isCalendar}}`
              - svg
            - if `{{p.isLabels}}`
              - each `{{p.labels}}` as `l` “{{l.name}}”
              - if `{{editable}}`
                - button aria-label=“Add label” type=“button”
                  - svg
            - if `{{p.projectPicker}}`
              - button aria-label=“{{p.aria}}” type=“button”
                - svg
                - “{{p.value}}”
            - if `{{p.inheritedProject}}`
              - svg
            - if `{{p.hasValue}}` “{{p.value}}”
            - if `{{p.hasNote}}` “{{p.note}}”
          - each `{{p.subs}}` as `u`
            - if `{{u.isDot}}`
            - if `{{u.isLock}}`
              - svg
            - if `{{u.isLink}}`
              - svg
            - if `{{u.isTask}}`
              - svg
            - “{{u.text}}”
            - if `{{u.hasNote}}` “{{u.note}}”
    - if `{{historyPanel}}`
      - aside aria-label=“Description history”
        - h2 “Description history”
        - button aria-label=“Close description history” type=“button”
          - svg
        - div role=“listbox” aria-label=“Description revisions”
          - each `{{revisions}}` as `v`
            - div role=“option” aria-selected=“{{v.selected}}”
              - “{{v.letter}}”
              - “{{v.summary}}”
              - “{{v.meta}}”
              - if `{{v.current}}` “Current”
        - “Restoring creates a new revision. History is never rewritten.”
- if `{{menuOpen}}`
  - div role=“menu” aria-label=“More actions”
    - each `{{menu}}` as `m`
      - if `{{m.isSep}}`
        - div role=“separator”
      - if `{{m.isItem}}`
        - button role=“menuitem” type=“button”
          - “{{m.label}}”
          - if `{{m.hasKey}}`
            - kbd “{{m.key}}”
          - if `{{m.isSub}}`
            - svg
  - if `{{markAsOpen}}`
    - div role=“menu” aria-label=“Mark as”
      - each `{{markAs}}` as `m`
        - button role=“menuitem” type=“button”
          - “{{m.label}}”
          - if `{{m.hasKey}}`
            - kbd “{{m.key}}”

## Copy

### Template

- “Task PAY-41 Fix Safari pay click”
- “Breadcrumb”
- “/”
- “PAY-41”
- “More actions”
- “PAY-41 was deleted”
- “Mei deleted Fix Safari pay click on Dec 10. You can restore it until Jan 9.”
- “Restore”
- “Task”
- “Fix Safari pay click”
- “Sub-task of {{parentNumber}} Safari checkout fixes, 2 of 4 sub-tasks done”
- “Sub-task of”
- “Safari checkout fixes”
- “2/4”
- “Properties”
- “Description”
- “Viewing revision 3 by Leen, Dec 9”
- “Restore this version”
- “The pay button does not respond to clicks in Safari. Customers on Safari cannot pay.”
- “The pay button on the checkout page does not respond to clicks in”
- “Safari 17”
- “Mei is editing here”
- “Mei”
- “. Customers on Safari cannot complete payment.”
- “safari-17-trace.png, uploading, 64 percent”
- “safari-17-trace.png”
- “Uploading 64%”
- “Type to filter blocks”
- “Insert block”
- “Blocks”
- “Sub-tasks”
- “1/3”
- “Add sub-task”
- “Delegated to Ada”
- “Owner {{t.owner}}”
- “Add sub-tasks”
- “Activity”
- “Unsubscribe”
- “Subscribers: Mei, Leen, you”
- “Comment by {{e.actor}}”
- “Add reaction”
- “Leave a reply”
- “Z”
- “Leave a reply…”
- “Running”
- “Leave a comment”
- “Leave a comment…”
- “Attach files”
- “Comment”
- “Add label”
- “Description history”
- “Close description history”
- “Description revisions”
- “Current”
- “Restoring creates a new revision. History is never rewritten.”
- “Mark as”

### Script (default data and state-switched copy)

- “M”
- “Backlog”
- “Planned”
- “In progress”
- “In review”
- “Changes requested”
- “Accepted”
- “Bug”
- “Safari”
- “Met”
- “Not yet met”
- “Safari 17: the pay window opens within 300 ms of a click”
- “Chrome and Firefox behavior unchanged”
- “VoiceOver reads the button label and price”
- “High priority”
- “Medium priority”
- “PAY-50”
- “Reproduce in Safari 17 with a WebKit trace”
- “PAY-51”
- “Replace the passive click listener on the pay button”
- “PAY-52”
- “Add a VoiceOver label with the price”
- “Mei”
- “Ada”
- “You”
- “Z”
- “created the Task”
- “imported GitHub Issue #88, set priority to High, added labels Bug and Safari”
- “Only Safari 17 is affected. Keep Chrome and Firefox unchanged.”
- “Leen and you”
- “Leen”
- “Confirmed on 17.2 as well. 17.1 is fine.”
- “marked this as blocked by PAY-38 Upgrade Stripe.js to v4”
- “delegated to Ada”
- “accepted the delegation”
- “is waiting on PAY-38”
- “Starts by itself when PAY-38 is accepted”
- “started on Leen's MacBook”
- “created 3 sub-tasks”
- “attempt failed: e2e timed out after 10 min”
- “Retry”
- “Revision r1”
- “superseded by r2”
- “finished on Leen's MacBook”
- “requested review from Mei”
- “requested review from you”
- “Mei left the Workspace”
- “Revision r2”
- “changes requested”
- “requested changes on r2”
- “VoiceOver still reads the button as 'button'. Add an accessible label with the price.”
- “Ada will pick this up”
- “Running · 12m”
- “Not started”
- “Waiting on PAY-38”
- “Failed”
- “Finished”
- “Status”
- “Project”
- “Payments v2”
- “Follows PAY-38”
- “Priority”
- “High”
- “Owner”
- “Unassigned”
- “Bot”
- “Leen's Bot”
- “Ada · MacBook offline”
- “Ada · Leen's MacBook”
- “Leen's MacBook offline”
- “Leen's MacBook”
- “Private to Leen's MacBook”
- “None”
- “Execution”
- “Reviewer”
- “Labels”
- “Bug, Safari”
- “Due date”
- “Dec 12”
- “Due Dec 12”
- “Blocked by”
- “PAY-38”
- “Blocked by PAY-38”
- “PAY-38 Upgrade Stripe.js to v4”
- “Related”
- “PAY-37”
- “Related PAY-37”
- “PAY-37 Checkout button redesign”
- “Links”
- “Issue #88”
- “PR #10812”
- “Created”
- “Dec 4 by Mei”
- “Updated”
- “2m ago”
- “1d ago”
- “9m ago”
- “Delegate…”
- “Copy link”
- “Copy ID”
- “Copy branch name”
- “Mark as”
- “Move to Project”
- “Create related”
- “Make a copy…”
- “Move to another Workspace…”
- “⌘⇧M”
- “Show description history”
- “Cancel Task”
- “Delete Task”
- “Parent of…”
- “Sub-task of…”
- “⌘⇧P”
- “Blocked by…”
- “M B”
- “Blocking…”
- “M X”
- “Related to…”
- “M R”
- “Duplicate of…”
- “M M”
- “L”
- “PAY-40”
- “Payments”
- “Edited the checklist”
- “Today, 10:42”
- “Added a checklist item”
- “Yesterday”
- “Edited the first paragraph”
- “Dec 9”
- “Imported from GitHub Issue #88”
- “Dec 4”
- “Heading”
- “A section title”
- “M3 3v10M13 3v10M3 8h10”
- “To-do”
- “Track a checklist”
- “M2.5 2.5h11v11h-11zM5.5 8.2l1.8 1.8 3.2-3.8”
- “List”
- “Bulleted or numbered”
- “M6 4h7M6 8h7M6 12h7M3 4h.01M3 8h.01M3 12h.01”
- “Code”
- “Monospaced snippet”
- “M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5”
- “Quote”
- “Call out a line”
- “M3 3v10M6.5 5h6.5M6.5 8h6.5M6.5 11h4”
- “Image”
- “Upload or paste”
- “M2.5 3.5h11v9h-11zM2.5 10.5l3-3 3 3 2-2 3 3M10 6.25h.01”
