<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Chat view (IOSChat)

- Source: [IOSChat.dc.html](../IOSChat.dc.html)
- Source hash: `sha256:502adfd12f48dcd4`
- Page title: Sigo iOS chat view
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `requestMode` | enum | options / terminal | "options" |
| `status` | enum | open / loading / notStarted / unavailable / error | "open" |
| `scene` | enum | turn / tools / subagents / blocks | "turn" |
| `composer` | enum | idle / short / typing / mention / image / attachmentMenu | "idle" |
| `activity` | enum | none / agents / collapsed | "none" |
| `loadingOlder` | boolean | true / false | false |
| `jumpToLatest` | boolean | true / false | false |
| `moreMenu` | boolean | true / false | false |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| requestMode=options / terminal, status=open, scene=turn, composer=idle, activity=none | ios | implemented | 1 |
| status=loading / notStarted / unavailable / error | ios | implemented | 0 |
| scene=tools / subagents / blocks | ios | implemented | 0 |
| composer=short / typing / mention / image | ios | partial | 0 |
| composer=attachmentMenu | ios | implemented | 1 |
| activity=agents / collapsed | ios | partial | 0 |
| loadingOlder=true / false, jumpToLatest=true / false | ios | implemented | 0 |
| moreMenu=true / false | ios | implemented | 1 |

State screenshots (run `pnpm design:render IOSChat` into `docs/design/export/IOSChat/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| requestMode=options, status=open, scene=turn, composer=idle, activity=none | dark | `IOSChat/requestMode-options__status-open__scene-turn__composer-idle__activity-none.dark.png` |
| requestMode=options, status=open, scene=turn, composer=idle, activity=none | light | `IOSChat/requestMode-options__status-open__scene-turn__composer-idle__activity-none.light.png` |
| requestMode=terminal, status=open, scene=turn, composer=idle, activity=none | dark | `IOSChat/requestMode-terminal__status-open__scene-turn__composer-idle__activity-none.dark.png` |
| requestMode=terminal, status=open, scene=turn, composer=idle, activity=none | light | `IOSChat/requestMode-terminal__status-open__scene-turn__composer-idle__activity-none.light.png` |
| status=loading | dark | `IOSChat/status-loading.dark.png` |
| status=loading | light | `IOSChat/status-loading.light.png` |
| status=notStarted | dark | `IOSChat/status-notStarted.dark.png` |
| status=notStarted | light | `IOSChat/status-notStarted.light.png` |
| status=unavailable | dark | `IOSChat/status-unavailable.dark.png` |
| status=unavailable | light | `IOSChat/status-unavailable.light.png` |
| status=error | dark | `IOSChat/status-error.dark.png` |
| status=error | light | `IOSChat/status-error.light.png` |
| scene=tools | dark | `IOSChat/scene-tools.dark.png` |
| scene=tools | light | `IOSChat/scene-tools.light.png` |
| scene=subagents | dark | `IOSChat/scene-subagents.dark.png` |
| scene=subagents | light | `IOSChat/scene-subagents.light.png` |
| scene=blocks | dark | `IOSChat/scene-blocks.dark.png` |
| scene=blocks | light | `IOSChat/scene-blocks.light.png` |
| composer=short | dark | `IOSChat/composer-short.dark.png` |
| composer=short | light | `IOSChat/composer-short.light.png` |
| composer=typing | dark | `IOSChat/composer-typing.dark.png` |
| composer=typing | light | `IOSChat/composer-typing.light.png` |
| composer=mention | dark | `IOSChat/composer-mention.dark.png` |
| composer=mention | light | `IOSChat/composer-mention.light.png` |
| composer=image | dark | `IOSChat/composer-image.dark.png` |
| composer=image | light | `IOSChat/composer-image.light.png` |
| composer=attachmentMenu | dark | `IOSChat/composer-attachmentMenu.dark.png` |
| composer=attachmentMenu | light | `IOSChat/composer-attachmentMenu.light.png` |
| activity=agents | dark | `IOSChat/activity-agents.dark.png` |
| activity=agents | light | `IOSChat/activity-agents.light.png` |
| activity=collapsed | dark | `IOSChat/activity-collapsed.dark.png` |
| activity=collapsed | light | `IOSChat/activity-collapsed.light.png` |
| loadingOlder=true, jumpToLatest=true | dark | `IOSChat/loadingOlder-true__jumpToLatest-true.dark.png` |
| loadingOlder=true, jumpToLatest=true | light | `IOSChat/loadingOlder-true__jumpToLatest-true.light.png` |
| loadingOlder=true, jumpToLatest=false | dark | `IOSChat/loadingOlder-true__jumpToLatest-false.dark.png` |
| loadingOlder=true, jumpToLatest=false | light | `IOSChat/loadingOlder-true__jumpToLatest-false.light.png` |
| loadingOlder=false, jumpToLatest=true | dark | `IOSChat/loadingOlder-false__jumpToLatest-true.dark.png` |
| loadingOlder=false, jumpToLatest=true | light | `IOSChat/loadingOlder-false__jumpToLatest-true.light.png` |
| loadingOlder=false, jumpToLatest=false | dark | `IOSChat/loadingOlder-false__jumpToLatest-false.dark.png` |
| loadingOlder=false, jumpToLatest=false | light | `IOSChat/loadingOlder-false__jumpToLatest-false.light.png` |
| moreMenu=true | dark | `IOSChat/moreMenu-true.dark.png` |
| moreMenu=true | light | `IOSChat/moreMenu-true.light.png` |
| moreMenu=false | dark | `IOSChat/moreMenu-false.dark.png` |
| moreMenu=false | light | `IOSChat/moreMenu-false.light.png` |

## Shared components

- **RequestCard** (platform=ios, theme={{theme}}, request-mode={{requestMode}})

## Token

`--accent`, `--danger`, `--elevation-floating`, `--elevation-overlay`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-disabled`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-key`, `--fill-key-active`, `--fill-primary`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-strong`, `--line`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-active`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-card-plain`, `--surface-float`, `--surface-glass`, `--surface-grouped`, `--syntax-keyword`, `--syntax-string`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- a aria-label=“Back to Inbox” → IOSInbox
  - svg
- a aria-label=“SIGO-13 wrap-up, sigo-13 · MacBook Pro. Pane 1 of 3. Show panes” → IOSPaneMap
  - “SIGO-13 wrap-up”
  - “sigo-13 · MacBook Pro”
- button aria-label=“More” aria-expanded=“{{moreMenuAttr}}” type=“button”
  - svg
- if `{{moreMenu}}`
  - div role=“menu” aria-label=“More”
    - div role=“group” aria-label=“View”
      - a role=“menuitemradio” aria-checked=“false” → IOSTerminal
        - svg
        - “Terminal”
      - span role=“menuitemradio” aria-checked=“true”
        - svg
        - “Chat”
    - div role=“separator”
    - a role=“menuitem” → IOSChanges
      - svg
      - “Changes”
      - “4 files”
    - a role=“menuitem” → IOSPaneMap
      - svg
      - “Panes”
      - “3”
- if `{{showLoadingOlder}}`
  - div role=“status”
    - svg
    - “Loading earlier messages”
- if `{{isOpen}}`
  - if `{{isTurn}}`
    - div role=“separator” aria-label=“New conversation” “New conversation · 10:12”
    - “Wrap up SIGO-13: merge the remaining sub-tickets, run check, then tick acceptance in the issue tracker.”
    - p
      - “SIGO-22 merged into the integration branch”
      - code “5a993123”
      - “, two reviews running in parallel.”
    - button aria-expanded=“false” type=“button”
      - svg
      - svg
      - “pnpm check”
      - “412 passed · 0 failed”
    - button aria-expanded=“false” type=“button”
      - svg
      - svg
      - “Read”
      - “acceptance.md”
    - button aria-expanded=“false” type=“button”
      - svg
      - svg
      - “Thinking · 12 s”
    - p “All four sub-tickets are done. Ready to tick SIGO-13 acceptance in the issue tracker. Android verified only up to the pairing page; observing, take control and input not tested on a real device.”
  - if `{{isTools}}`
    - “Run the Codex rollout tests and fix whatever fails.”
    - p “One test failed. Fixing the fixture and running it again.”
    - button aria-expanded=“true” type=“button”
      - svg
      - svg
      - “pnpm vitest run”
      - “1 failed · 411 passed”
    - “FAIL src/codex-rollout.test.ts > reads spawn_agent calls AssertionError: expected 2 to be 3 ❯ src/codex-rollout.test.ts:48:21”
    - “Exit 1”
    - button type=“button” “Show all 48 lines”
    - a aria-label=“Edit codex-rollout.ts, 4 lines added, 2 removed. Open in Changes” → IOSChanges
      - svg
      - “Edit”
      - “codex-rollout.ts”
      - “+4”
      - “−2”
    - button aria-expanded=“false” type=“button”
      - svg
      - svg
      - “Search”
      - “spawn_agent · 6 files”
    - button aria-expanded=“false” type=“button”
      - svg
      - svg
      - “pnpm vitest run”
      - “12 s”
  - if `{{isSubagents}}`
    - “Map the transcript records and review ChatThread against its board, in the background.”
    - p “Both checks run in the background. I'll merge once they report.”
    - section aria-label=“Background subagent Explore, running”
      - button aria-expanded=“false” type=“button”
        - svg
        - “Started in background”
        - “Explore · Find every record kind in transcripts”
    - section aria-label=“Background subagent Review, done”
      - button aria-expanded=“false” type=“button”
        - svg
        - “Review”
        - “Check ChatThread against its board”
      - “Background · 4 tools · 1 m 12 s”
      - a “Finished at 12:48 · Result below”
    - p “Meanwhile, the composer spec is updated.”
    - section aria-label=“Review finished”
      - svg
      - “Review finished”
      - “in the background, 1 m 12 s · 12:48”
      - p “No mismatches in the tool rows. The composer keeps the capsule radius after it grows past two lines; see ChatComposer.tsx line 88.”
  - if `{{isBlocks}}`
    - div role=“separator” aria-label=“Context compacted” “Context compacted · 11:40”
    - div role=“img” aria-label=“Pasted image 1”
      - svg
    - “Make”
    - svg
    - “RequestCard.dc.html”
    - “match this screenshot.”
    - h3 “Settled state”
    - p “The card keeps the question and says where it was answered:”
    - “tsx”
    - button type=“button” “Copy”
    - “if”
    - “(settled)”
    - “return”
    - “<SettledHeader by=”
    - “"iPhone"”
    - “at={answeredAt} />;”
    - “return”
    - “<Options options={options} />;”
    - table
      - “State”
      - “Header”
      - “Body”
      - “Waiting”
      - “Needs you”
      - “Options”
      - “Answered”
      - “Answered on iPhone”
      - “Chosen option”
- if `{{isLoading}}`
  - div role=“status” aria-label=“Loading conversation”
    - each `{{skeleton}}` as `b`
- if `{{hasNotice}}`
  - if `{{isNotStarted}}`
    - svg
  - if `{{isUnavailable}}`
    - svg
  - if `{{isError}}`
    - svg
  - h2 “{{notice.title}}”
  - p “{{notice.body}}”
  - if `{{notice.hasActions}}`
    - if `{{isError}}`
      - button type=“button” “Try again”
    - a → IOSTerminal “Open in terminal”
- if `{{showJump}}`
  - button aria-label=“Jump to latest” type=“button”
    - svg
- if `{{hasActivity}}`
  - section aria-label=“Background work”
    - if `{{activityCollapsed}}`
      - button aria-expanded=“false” type=“button”
        - “4 running in the background”
        - svg
    - if `{{activityOpen}}`
      - each `{{agents}}` as `a`
        - button aria-label=“{{a.label}}” aria-expanded=“false” type=“button”
          - svg
          - “{{a.type}}”
          - “{{a.task}}”
          - “{{a.meta}}”
          - svg
          - “{{a.latest}}”
- if `{{showRequest}}`
  - component **RequestCard**
- if `{{showFoldedRequest}}`
  - button aria-label=“Waiting for reply: {{question}} Show request” type=“button”
    - “Waiting for reply”
    - “{{question}}”
    - svg
- if `{{isMention}}`
  - div role=“listbox” aria-label=“Files”
    - each `{{mentions}}` as `m`
      - div role=“option” aria-selected=“{{m.sel}}”
        - svg
        - “{{m.match}}”
        - “{{m.rest}}”
        - “{{m.dir}}”
- if `{{hasComposer}}`
  - if `{{isIdle}}`
    - button aria-label=“Attach images” type=“button”
      - svg
    - label “Message claude”
    - input type=“text” placeholder=“Message claude”
    - button aria-label=“Send” type=“button”
      - svg
  - if `{{isTyped}}`
    - div role=“textbox” aria-label=“Message claude”
      - “{{draft}}”
      - if `{{isMention}}` “@chat-th”
    - div role=“toolbar” aria-label=“Message tools”
      - button aria-label=“Attach images” type=“button”
        - svg
      - button aria-label=“Send” type=“button”
        - svg
  - if `{{isImage}}`
    - div role=“group” aria-label=“Images”
      - div role=“img” aria-label=“Image 1”
        - svg
      - button aria-label=“Remove image 1” type=“button”
        - svg
      - div role=“img” aria-label=“Image 2, uploading 60%”
        - svg
      - button aria-label=“Remove image 2” type=“button”
        - svg
    - button aria-label=“Attach images” type=“button”
      - svg
    - “Make the card match this”
    - button aria-label=“Uploading image” type=“button”
      - svg
- if `{{keyboardUp}}`
  - each `{{kbRows}}` as `r`
    - each `{{r.keys}}` as `k` “{{k.label}}”
- if `{{showAttachmentMenu}}`
  - div role=“dialog” aria-label=“Attach images”
    - button type=“button” “Photo Library”
    - button type=“button” “Paste Image”
  - button type=“button” “Cancel”

## Copy

### Template

- “Back to Inbox”
- “SIGO-13 wrap-up, sigo-13 · MacBook Pro. Pane 1 of 3. Show panes”
- “SIGO-13 wrap-up”
- “sigo-13 · MacBook Pro”
- “More”
- “View”
- “Terminal”
- “Chat”
- “Changes”
- “4 files”
- “Panes”
- “3”
- “Loading earlier messages”
- “New conversation”
- “New conversation · 10:12”
- “Wrap up SIGO-13: merge the remaining sub-tickets, run check, then tick acceptance in the issue tracker.”
- “SIGO-22 merged into the integration branch”
- “5a993123”
- “, two reviews running in parallel.”
- “pnpm check”
- “412 passed · 0 failed”
- “Read”
- “acceptance.md”
- “Thinking · 12 s”
- “All four sub-tickets are done. Ready to tick SIGO-13 acceptance in the issue tracker. Android verified only up to the pairing page; observing, take control and input not tested on a real device.”
- “Run the Codex rollout tests and fix whatever fails.”
- “One test failed. Fixing the fixture and running it again.”
- “pnpm vitest run”
- “1 failed · 411 passed”
- “FAIL src/codex-rollout.test.ts > reads spawn_agent calls AssertionError: expected 2 to be 3 ❯ src/codex-rollout.test.ts:48:21”
- “Exit 1”
- “Show all 48 lines”
- “Edit codex-rollout.ts, 4 lines added, 2 removed. Open in Changes”
- “Edit”
- “codex-rollout.ts”
- “+4”
- “−2”
- “Search”
- “spawn_agent · 6 files”
- “12 s”
- “Map the transcript records and review ChatThread against its board, in the background.”
- “Both checks run in the background. I'll merge once they report.”
- “Background subagent Explore, running”
- “Started in background”
- “Explore · Find every record kind in transcripts”
- “Background subagent Review, done”
- “Review”
- “Check ChatThread against its board”
- “Background · 4 tools · 1 m 12 s”
- “Finished at 12:48 · Result below”
- “Meanwhile, the composer spec is updated.”
- “Review finished”
- “in the background, 1 m 12 s · 12:48”
- “No mismatches in the tool rows. The composer keeps the capsule radius after it grows past two lines; see ChatComposer.tsx line 88.”
- “Context compacted”
- “Context compacted · 11:40”
- “Pasted image 1”
- “Make”
- “RequestCard.dc.html”
- “match this screenshot.”
- “Settled state”
- “The card keeps the question and says where it was answered:”
- “tsx”
- “Copy”
- “if”
- “(settled)”
- “return”
- “<SettledHeader by=”
- “"iPhone"”
- “at={answeredAt} />;”
- “<Options options={options} />;”
- “State”
- “Header”
- “Body”
- “Waiting”
- “Needs you”
- “Options”
- “Answered”
- “Answered on iPhone”
- “Chosen option”
- “Loading conversation”
- “Try again”
- “Open in terminal”
- “Jump to latest”
- “Background work”
- “4 running in the background”
- “Waiting for reply: {{question}} Show request”
- “Waiting for reply”
- “Files”
- “Attach images”
- “Message claude”
- “Send”
- “@chat-th”
- “Message tools”
- “Images”
- “Image 1”
- “Remove image 1”
- “Image 2, uploading 60%”
- “Remove image 2”
- “Make the card match this”
- “Uploading image”
- “Photo Library”
- “Paste Image”
- “Cancel”

### Script (default data and state-switched copy)

- “No conversation yet”
- “Messages you send here start one in this terminal.”
- “Chat isn't available for this terminal”
- “Claude Code 2.3.0 is newer than this version of Sigo supports. The terminal view still works.”
- “Couldn't load this conversation”
- “Reading the transcript failed. The terminal is unaffected.”
- “Use the settled state from the board, run design:check, then send me the renders before committing.”
- “Make the running strip match”
- “Mark them as "unverified items" and advance to done?”
- “Explore”
- “Find transcript record kinds”
- “Read subagents/agent-a3f.jsonl”
- “Explore, 9 tools, 2 minutes 14 seconds”
- “Review”
- “Check ChatThread against its board”
- “Read ChatThread.dc.html”
- “Review, 4 tools, 48 seconds”
- “ChatThread”
- “ABC”
