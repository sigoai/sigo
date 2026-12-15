<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Explainers (IOSExplainers)

- Source: [IOSExplainers.dc.html](../IOSExplainers.dc.html)
- Source hash: `sha256:4e1d8af5cd534cf7`
- Page title: iOS - Explainers
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | list / list-older / list-shared / list-empty / reader / reader-shared / reader-public / reader-public-behind / selected / markers / follow-up / follow-up-new / follow-up-waiting / follow-up-answer / comment / comment-thread / inbox-request / approve / approve-secret / approve-suspicious / approve-name / approve-update | "list" |
| `platform` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=list / list-older / list-shared / list-empty / reader / reader-shared / reader-public / reader-public-behind / selected / markers / follow-up / follow-up-new / follow-up-waiting / follow-up-answer / comment / comment-thread / inbox-request / approve / approve-secret / approve-suspicious / approve-name / approve-update | ios | not-started | 0 |

State screenshots (run `pnpm design:render IOSExplainers` into `docs/design/export/IOSExplainers/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=list | dark | `IOSExplainers/view-list.dark.png` |
| view=list | light | `IOSExplainers/view-list.light.png` |
| view=list-older | dark | `IOSExplainers/view-list-older.dark.png` |
| view=list-older | light | `IOSExplainers/view-list-older.light.png` |
| view=list-shared | dark | `IOSExplainers/view-list-shared.dark.png` |
| view=list-shared | light | `IOSExplainers/view-list-shared.light.png` |
| view=list-empty | dark | `IOSExplainers/view-list-empty.dark.png` |
| view=list-empty | light | `IOSExplainers/view-list-empty.light.png` |
| view=reader | dark | `IOSExplainers/view-reader.dark.png` |
| view=reader | light | `IOSExplainers/view-reader.light.png` |
| view=reader-shared | dark | `IOSExplainers/view-reader-shared.dark.png` |
| view=reader-shared | light | `IOSExplainers/view-reader-shared.light.png` |
| view=reader-public | dark | `IOSExplainers/view-reader-public.dark.png` |
| view=reader-public | light | `IOSExplainers/view-reader-public.light.png` |
| view=reader-public-behind | dark | `IOSExplainers/view-reader-public-behind.dark.png` |
| view=reader-public-behind | light | `IOSExplainers/view-reader-public-behind.light.png` |
| view=selected | dark | `IOSExplainers/view-selected.dark.png` |
| view=selected | light | `IOSExplainers/view-selected.light.png` |
| view=markers | dark | `IOSExplainers/view-markers.dark.png` |
| view=markers | light | `IOSExplainers/view-markers.light.png` |
| view=follow-up | dark | `IOSExplainers/view-follow-up.dark.png` |
| view=follow-up | light | `IOSExplainers/view-follow-up.light.png` |
| view=follow-up-new | dark | `IOSExplainers/view-follow-up-new.dark.png` |
| view=follow-up-new | light | `IOSExplainers/view-follow-up-new.light.png` |
| view=follow-up-waiting | dark | `IOSExplainers/view-follow-up-waiting.dark.png` |
| view=follow-up-waiting | light | `IOSExplainers/view-follow-up-waiting.light.png` |
| view=follow-up-answer | dark | `IOSExplainers/view-follow-up-answer.dark.png` |
| view=follow-up-answer | light | `IOSExplainers/view-follow-up-answer.light.png` |
| view=comment | dark | `IOSExplainers/view-comment.dark.png` |
| view=comment | light | `IOSExplainers/view-comment.light.png` |
| view=comment-thread | dark | `IOSExplainers/view-comment-thread.dark.png` |
| view=comment-thread | light | `IOSExplainers/view-comment-thread.light.png` |
| view=inbox-request | dark | `IOSExplainers/view-inbox-request.dark.png` |
| view=inbox-request | light | `IOSExplainers/view-inbox-request.light.png` |
| view=approve | dark | `IOSExplainers/view-approve.dark.png` |
| view=approve | light | `IOSExplainers/view-approve.light.png` |
| view=approve-secret | dark | `IOSExplainers/view-approve-secret.dark.png` |
| view=approve-secret | light | `IOSExplainers/view-approve-secret.light.png` |
| view=approve-suspicious | dark | `IOSExplainers/view-approve-suspicious.dark.png` |
| view=approve-suspicious | light | `IOSExplainers/view-approve-suspicious.light.png` |
| view=approve-name | dark | `IOSExplainers/view-approve-name.dark.png` |
| view=approve-name | light | `IOSExplainers/view-approve-name.light.png` |
| view=approve-update | dark | `IOSExplainers/view-approve-update.dark.png` |
| view=approve-update | light | `IOSExplainers/view-approve-update.light.png` |

## Shared components

- **WebExplainerPublic** (theme={{theme}}, preview=true, compact=true, diff={{diff}}, version={{approveVersion}}, show-name={{named}})

## Token

`--accent`, `--accent-dim`, `--danger`, `--elevation-modal`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-accent-dim`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--line`, `--line-control`, `--line-glass`, `--line-hair`, `--status-active`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-glass`, `--surface-grouped`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- “9:41”
- svg
- header
  - if `{{pushed}}`
    - button aria-label=“{{backLabel}}” type=“button”
      - svg
  - if `{{inbox}}`
  - h1 “{{title}}”
  - if `{{reader}}`
    - button type=“button” “Share”
- if `{{list}}`
  - main
    - div role=“tablist” aria-label=“Explainer list”
      - button role=“tab” aria-selected=“{{mineSelected}}” type=“button” “Mine”
      - button role=“tab” aria-selected=“{{sharedSelected}}” type=“button” “Shared with me”
    - if `{{empty}}`
      - p “Ask an agent to explain something. It will appear here.”
    - if `{{hasRows}}`
      - ul aria-label=“Recently used”
        - each `{{rows}}` as `row`
          - li
            - a
              - svg
              - “{{row.title}}”
              - “{{row.meta}}”
              - svg
    - if `{{hasOlder}}`
      - button aria-expanded=“{{olderOpen}}” type=“button” “Older”
    - if `{{older}}`
      - ul aria-label=“Older”
        - li
          - a
            - svg
            - “Tracing a request”
            - “sigo / Nov 8”
- if `{{reader}}`
  - section aria-label=“Explainer settings and audience”
    - button aria-label=“Version history, {{readerVersion}}” type=“button” “{{readerVersion}}”
    - “{{audience}}”
    - if `{{published}}` “Public: v3”
    - if `{{behind}}`
      - button type=“button” “Update to v5”
    - p “3 of 12 source files changed / Dec 15”
  - main
    - article aria-label=“Explainer content”
      - “{{dateLabel}}”
      - h2 “How retry works”
      - p
        - “A request can time out after the server has already accepted it.”
        - mark “A retry uses the same request ID”
        - “so the server can return the original result without applying the work twice.”
      - if `{{selectionTools}}`
        - div role=“group” aria-label=“Selected content”
          - button type=“button” “Ask”
          - if `{{sharedReader}}`
            - button type=“button” “Comment”
      - if `{{markers}}`
        - div role=“group” aria-label=“Discussion markers”
          - button aria-label=“1 private follow-up” type=“button” “Ask 1”
          - button aria-label=“1 Workspace comment” type=“button” “Comment 1”
      - figure aria-label=“A timed-out request retries with the same ID”
        - “Send request”
        - “Wait for response”
        - “Retry with the same ID”
      - h3 “When to stop”
      - p “{{stopText}}”
- if `{{inbox}}`
  - main
    - h2 “Needs you”
    - article aria-label=“Public Explainer approval request”
      - h3 “Make v3 public?”
      - p “How retry works / Claude on MacBook Pro”
      - p “Review the version before approving.”
      - a “Review v3”
  - nav aria-label=“Root tabs”
    - button aria-current=“page” type=“button” “Inbox”
    - button type=“button” “Bots”
    - button type=“button” “Spaces”
- if `{{approval}}`
  - main
    - header
      - h2 “How retry works”
      - p “{{reviewNote}}”
    - section aria-label=“Automatic check”
      - strong role=“status” “{{check}}”
      - p “{{checkNote}}”
      - if `{{blocked}}`
        - button type=“button” “Ask agent to remove”
    - if `{{named}}`
      - label
        - “Show my name (Taylor Kim)”
        - input role=“switch” aria-label=“Show my name” type=“checkbox”
    - if `{{anonymous}}`
      - label
        - “Show my name (Taylor Kim)”
        - input role=“switch” aria-label=“Show my name” type=“checkbox”
    - section aria-label=“Public preview”
      - h2 “Public preview”
      - component **WebExplainerPublic**
  - footer
    - p “Anyone with the link can read and forward this”
    - if `{{blocked}}`
      - button type=“button” “Make v3 public”
    - if `{{canApprove}}`
      - button type=“button” “{{approveAction}}”
- if `{{sheet}}`
  - section role=“dialog” aria-label=“{{sheetTitle}}” aria-modal=“true”
    - header
      - h2 “{{sheetTitle}}”
      - button type=“button” “Close”
    - p “{{sheetMeta}}”
    - “A retry uses the same request ID”
    - if `{{answered}}`
      - section aria-label=“Follow-up answer”
        - “Can the request be applied twice?”
        - p “The server returns the first result for the same request ID.”
      - button type=“button” “Post to comment”
    - if `{{waiting}}`
      - section aria-label=“Queued follow-up”
        - “Can the request be applied twice?”
        - p “Sends when MacBook Pro is online.”
      - button type=“button” “Withdraw”
      - button type=“button” “Choose a computer”
    - if `{{commentThread}}`
      - section aria-label=“Workspace comment”
        - “Sam Rivera”
        - p “Can we clarify who creates this request ID?”
    - if `{{composer}}`
      - label
        - “{{composerLabel}}”
        - textarea placeholder=“{{placeholder}}”
      - if `{{commentThread}}`
        - button type=“button” “Resolve”
      - button type=“button” “{{sheetAction}}”

## Copy

### Template

- “9:41”
- “Share”
- “Explainer list”
- “Mine”
- “Shared with me”
- “Ask an agent to explain something. It will appear here.”
- “Recently used”
- “Older”
- “Tracing a request”
- “sigo / Nov 8”
- “Explainer settings and audience”
- “Version history, {{readerVersion}}”
- “Public: v3”
- “Update to v5”
- “3 of 12 source files changed / Dec 15”
- “Explainer content”
- “How retry works”
- “A request can time out after the server has already accepted it.”
- “A retry uses the same request ID”
- “so the server can return the original result without applying the work twice.”
- “Selected content”
- “Ask”
- “Comment”
- “Discussion markers”
- “1 private follow-up”
- “Ask 1”
- “1 Workspace comment”
- “Comment 1”
- “A timed-out request retries with the same ID”
- “Send request”
- “Wait for response”
- “Retry with the same ID”
- “When to stop”
- “Needs you”
- “Public Explainer approval request”
- “Make v3 public?”
- “How retry works / Claude on MacBook Pro”
- “Review the version before approving.”
- “Review v3”
- “Root tabs”
- “Inbox”
- “Bots”
- “Spaces”
- “Automatic check”
- “Ask agent to remove”
- “Show my name (Taylor Kim)”
- “Show my name”
- “Public preview”
- “Anyone with the link can read and forward this”
- “Make v3 public”
- “Close”
- “Follow-up answer”
- “Can the request be applied twice?”
- “The server returns the first result for the same request ID.”
- “Post to comment”
- “Queued follow-up”
- “Sends when MacBook Pro is online.”
- “Withdraw”
- “Choose a computer”
- “Workspace comment”
- “Sam Rivera”
- “Can we clarify who creates this request ID?”
- “Resolve”

### Script (default data and state-switched copy)

- “Explainers”
- “Inbox”
- “Review”
- “How retry works”
- “Back to search”
- “Back to Inbox”
- “Back to Explainers”
- “M20 12H4m7-7-7 7 7 7”
- “m14 5-7 7 7 7”
- “Handling slow requests”
- “sigo / Payments / Dec 12”
- “M3 13h6V8h5V3h5”
- “sigo / Today, 10:42 AM”
- “M1 5h6v7H1zm14 0h6v7h-6zM7 8.5h8”
- “What happens during sign-in”
- “sigo / Yesterday”
- “M2 3h6v6H2zm12 0h6v6h-6zM8 6h6m-3 0v9”
- “How the cache handles misses”
- “sigo / Dec 10”
- “Payments”
- “Only you”
- “Dec 10, 2026”
- “Dec 15, 2026”
- “Retry until the request budget runs out.”
- “Each attempt uses the remaining request budget. Stop once that budget runs out or once the server returns a permanent error.”
- “Workspace comments”
- “Private follow-up”
- “Visible to members and Guests in Payments”
- “Waiting for MacBook Pro”
- “New agent on MacBook Pro”
- “Original conversation”
- “Comment”
- “Question”
- “Write a comment...”
- “Ask about this selection...”
- “Post comment”
- “Send question”
- “Make”
- “Changes from public v3 / Collapsed content expanded”
- “Collapsed content expanded for review”
- “This version contains a secret”
- “Check these findings”
- “No secrets found by automatic check”
- “Access token [redacted] / Inline script”
- “Internal host name / HTML comment: retry.internal.example”
- “The check includes scripts, comments and hidden text.”
