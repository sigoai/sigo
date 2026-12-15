<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Explainer discussion (DeskExplainerDiscussion)

- Source: [DeskExplainerDiscussion.dc.html](../DeskExplainerDiscussion.dc.html)
- Source hash: `sha256:4e1d5ec71ef176ac`
- Page title: Desktop / Web - Explainer follow-ups and comments
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `width` | enum | wide / narrow | "wide" |
| `view` | enum | select-text / select-diagram / select-private / select-guest / ask-original / ask-new / ask-waiting / ask-untrusted / queued / waiting / delivered / answered / needs-you / withdrawn / failed / unanchored / markers / comment-compose / comment-stale / comment-addressed / comment-reply / comment-resolved / ask-agent / post-to-comment / comment-posted / comment-copy | "select-text" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| width=wide / narrow, view=select-text / select-diagram / select-private / select-guest / ask-original / ask-new / ask-waiting / ask-untrusted / queued / waiting / delivered / answered / needs-you / withdrawn / failed / unanchored / markers / comment-compose / comment-stale / comment-addressed / comment-reply / comment-resolved / ask-agent / post-to-comment / comment-posted / comment-copy | desktop | not-started | 0 |
| width=wide / narrow, view=select-text / select-diagram / select-private / select-guest / ask-original / ask-new / ask-waiting / ask-untrusted / queued / waiting / delivered / answered / needs-you / withdrawn / failed / unanchored / markers / comment-compose / comment-stale / comment-addressed / comment-reply / comment-resolved / ask-agent / post-to-comment / comment-posted / comment-copy | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskExplainerDiscussion` into `docs/design/export/DeskExplainerDiscussion/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| width=wide, view=select-text | dark | `DeskExplainerDiscussion/width-wide__view-select-text.dark.png` |
| width=wide, view=select-text | light | `DeskExplainerDiscussion/width-wide__view-select-text.light.png` |
| width=wide, view=select-diagram | dark | `DeskExplainerDiscussion/width-wide__view-select-diagram.dark.png` |
| width=wide, view=select-diagram | light | `DeskExplainerDiscussion/width-wide__view-select-diagram.light.png` |
| width=wide, view=select-private | dark | `DeskExplainerDiscussion/width-wide__view-select-private.dark.png` |
| width=wide, view=select-private | light | `DeskExplainerDiscussion/width-wide__view-select-private.light.png` |
| width=wide, view=select-guest | dark | `DeskExplainerDiscussion/width-wide__view-select-guest.dark.png` |
| width=wide, view=select-guest | light | `DeskExplainerDiscussion/width-wide__view-select-guest.light.png` |
| width=wide, view=ask-original | dark | `DeskExplainerDiscussion/width-wide__view-ask-original.dark.png` |
| width=wide, view=ask-original | light | `DeskExplainerDiscussion/width-wide__view-ask-original.light.png` |
| width=wide, view=ask-new | dark | `DeskExplainerDiscussion/width-wide__view-ask-new.dark.png` |
| width=wide, view=ask-new | light | `DeskExplainerDiscussion/width-wide__view-ask-new.light.png` |
| width=wide, view=ask-waiting | dark | `DeskExplainerDiscussion/width-wide__view-ask-waiting.dark.png` |
| width=wide, view=ask-waiting | light | `DeskExplainerDiscussion/width-wide__view-ask-waiting.light.png` |
| width=wide, view=ask-untrusted | dark | `DeskExplainerDiscussion/width-wide__view-ask-untrusted.dark.png` |
| width=wide, view=ask-untrusted | light | `DeskExplainerDiscussion/width-wide__view-ask-untrusted.light.png` |
| width=wide, view=queued | dark | `DeskExplainerDiscussion/width-wide__view-queued.dark.png` |
| width=wide, view=queued | light | `DeskExplainerDiscussion/width-wide__view-queued.light.png` |
| width=wide, view=waiting | dark | `DeskExplainerDiscussion/width-wide__view-waiting.dark.png` |
| width=wide, view=waiting | light | `DeskExplainerDiscussion/width-wide__view-waiting.light.png` |
| width=wide, view=delivered | dark | `DeskExplainerDiscussion/width-wide__view-delivered.dark.png` |
| width=wide, view=delivered | light | `DeskExplainerDiscussion/width-wide__view-delivered.light.png` |
| width=wide, view=answered | dark | `DeskExplainerDiscussion/width-wide__view-answered.dark.png` |
| width=wide, view=answered | light | `DeskExplainerDiscussion/width-wide__view-answered.light.png` |
| width=wide, view=needs-you | dark | `DeskExplainerDiscussion/width-wide__view-needs-you.dark.png` |
| width=wide, view=needs-you | light | `DeskExplainerDiscussion/width-wide__view-needs-you.light.png` |
| width=wide, view=withdrawn | dark | `DeskExplainerDiscussion/width-wide__view-withdrawn.dark.png` |
| width=wide, view=withdrawn | light | `DeskExplainerDiscussion/width-wide__view-withdrawn.light.png` |
| width=wide, view=failed | dark | `DeskExplainerDiscussion/width-wide__view-failed.dark.png` |
| width=wide, view=failed | light | `DeskExplainerDiscussion/width-wide__view-failed.light.png` |
| width=wide, view=unanchored | dark | `DeskExplainerDiscussion/width-wide__view-unanchored.dark.png` |
| width=wide, view=unanchored | light | `DeskExplainerDiscussion/width-wide__view-unanchored.light.png` |
| width=wide, view=markers | dark | `DeskExplainerDiscussion/width-wide__view-markers.dark.png` |
| width=wide, view=markers | light | `DeskExplainerDiscussion/width-wide__view-markers.light.png` |
| width=wide, view=comment-compose | dark | `DeskExplainerDiscussion/width-wide__view-comment-compose.dark.png` |
| width=wide, view=comment-compose | light | `DeskExplainerDiscussion/width-wide__view-comment-compose.light.png` |
| width=wide, view=comment-stale | dark | `DeskExplainerDiscussion/width-wide__view-comment-stale.dark.png` |
| width=wide, view=comment-stale | light | `DeskExplainerDiscussion/width-wide__view-comment-stale.light.png` |
| width=wide, view=comment-addressed | dark | `DeskExplainerDiscussion/width-wide__view-comment-addressed.dark.png` |
| width=wide, view=comment-addressed | light | `DeskExplainerDiscussion/width-wide__view-comment-addressed.light.png` |
| width=wide, view=comment-reply | dark | `DeskExplainerDiscussion/width-wide__view-comment-reply.dark.png` |
| width=wide, view=comment-reply | light | `DeskExplainerDiscussion/width-wide__view-comment-reply.light.png` |
| width=wide, view=comment-resolved | dark | `DeskExplainerDiscussion/width-wide__view-comment-resolved.dark.png` |
| width=wide, view=comment-resolved | light | `DeskExplainerDiscussion/width-wide__view-comment-resolved.light.png` |
| width=wide, view=ask-agent | dark | `DeskExplainerDiscussion/width-wide__view-ask-agent.dark.png` |
| width=wide, view=ask-agent | light | `DeskExplainerDiscussion/width-wide__view-ask-agent.light.png` |
| width=wide, view=post-to-comment | dark | `DeskExplainerDiscussion/width-wide__view-post-to-comment.dark.png` |
| width=wide, view=post-to-comment | light | `DeskExplainerDiscussion/width-wide__view-post-to-comment.light.png` |
| width=wide, view=comment-posted | dark | `DeskExplainerDiscussion/width-wide__view-comment-posted.dark.png` |
| width=wide, view=comment-posted | light | `DeskExplainerDiscussion/width-wide__view-comment-posted.light.png` |
| width=wide, view=comment-copy | dark | `DeskExplainerDiscussion/width-wide__view-comment-copy.dark.png` |
| width=wide, view=comment-copy | light | `DeskExplainerDiscussion/width-wide__view-comment-copy.light.png` |
| width=narrow, view=select-text | dark | `DeskExplainerDiscussion/width-narrow__view-select-text.dark.png` |
| width=narrow, view=select-text | light | `DeskExplainerDiscussion/width-narrow__view-select-text.light.png` |
| width=narrow, view=select-diagram | dark | `DeskExplainerDiscussion/width-narrow__view-select-diagram.dark.png` |
| width=narrow, view=select-diagram | light | `DeskExplainerDiscussion/width-narrow__view-select-diagram.light.png` |
| width=narrow, view=select-private | dark | `DeskExplainerDiscussion/width-narrow__view-select-private.dark.png` |
| width=narrow, view=select-private | light | `DeskExplainerDiscussion/width-narrow__view-select-private.light.png` |
| width=narrow, view=select-guest | dark | `DeskExplainerDiscussion/width-narrow__view-select-guest.dark.png` |
| width=narrow, view=select-guest | light | `DeskExplainerDiscussion/width-narrow__view-select-guest.light.png` |
| width=narrow, view=ask-original | dark | `DeskExplainerDiscussion/width-narrow__view-ask-original.dark.png` |
| width=narrow, view=ask-original | light | `DeskExplainerDiscussion/width-narrow__view-ask-original.light.png` |
| width=narrow, view=ask-new | dark | `DeskExplainerDiscussion/width-narrow__view-ask-new.dark.png` |
| width=narrow, view=ask-new | light | `DeskExplainerDiscussion/width-narrow__view-ask-new.light.png` |
| width=narrow, view=ask-waiting | dark | `DeskExplainerDiscussion/width-narrow__view-ask-waiting.dark.png` |
| width=narrow, view=ask-waiting | light | `DeskExplainerDiscussion/width-narrow__view-ask-waiting.light.png` |
| width=narrow, view=ask-untrusted | dark | `DeskExplainerDiscussion/width-narrow__view-ask-untrusted.dark.png` |
| width=narrow, view=ask-untrusted | light | `DeskExplainerDiscussion/width-narrow__view-ask-untrusted.light.png` |
| width=narrow, view=queued | dark | `DeskExplainerDiscussion/width-narrow__view-queued.dark.png` |
| width=narrow, view=queued | light | `DeskExplainerDiscussion/width-narrow__view-queued.light.png` |
| width=narrow, view=waiting | dark | `DeskExplainerDiscussion/width-narrow__view-waiting.dark.png` |
| width=narrow, view=waiting | light | `DeskExplainerDiscussion/width-narrow__view-waiting.light.png` |
| width=narrow, view=delivered | dark | `DeskExplainerDiscussion/width-narrow__view-delivered.dark.png` |
| width=narrow, view=delivered | light | `DeskExplainerDiscussion/width-narrow__view-delivered.light.png` |
| width=narrow, view=answered | dark | `DeskExplainerDiscussion/width-narrow__view-answered.dark.png` |
| width=narrow, view=answered | light | `DeskExplainerDiscussion/width-narrow__view-answered.light.png` |
| width=narrow, view=needs-you | dark | `DeskExplainerDiscussion/width-narrow__view-needs-you.dark.png` |
| width=narrow, view=needs-you | light | `DeskExplainerDiscussion/width-narrow__view-needs-you.light.png` |
| width=narrow, view=withdrawn | dark | `DeskExplainerDiscussion/width-narrow__view-withdrawn.dark.png` |
| width=narrow, view=withdrawn | light | `DeskExplainerDiscussion/width-narrow__view-withdrawn.light.png` |
| width=narrow, view=failed | dark | `DeskExplainerDiscussion/width-narrow__view-failed.dark.png` |
| width=narrow, view=failed | light | `DeskExplainerDiscussion/width-narrow__view-failed.light.png` |
| width=narrow, view=unanchored | dark | `DeskExplainerDiscussion/width-narrow__view-unanchored.dark.png` |
| width=narrow, view=unanchored | light | `DeskExplainerDiscussion/width-narrow__view-unanchored.light.png` |
| width=narrow, view=markers | dark | `DeskExplainerDiscussion/width-narrow__view-markers.dark.png` |
| width=narrow, view=markers | light | `DeskExplainerDiscussion/width-narrow__view-markers.light.png` |
| width=narrow, view=comment-compose | dark | `DeskExplainerDiscussion/width-narrow__view-comment-compose.dark.png` |
| width=narrow, view=comment-compose | light | `DeskExplainerDiscussion/width-narrow__view-comment-compose.light.png` |
| width=narrow, view=comment-stale | dark | `DeskExplainerDiscussion/width-narrow__view-comment-stale.dark.png` |
| width=narrow, view=comment-stale | light | `DeskExplainerDiscussion/width-narrow__view-comment-stale.light.png` |
| width=narrow, view=comment-addressed | dark | `DeskExplainerDiscussion/width-narrow__view-comment-addressed.dark.png` |
| width=narrow, view=comment-addressed | light | `DeskExplainerDiscussion/width-narrow__view-comment-addressed.light.png` |
| width=narrow, view=comment-reply | dark | `DeskExplainerDiscussion/width-narrow__view-comment-reply.dark.png` |
| width=narrow, view=comment-reply | light | `DeskExplainerDiscussion/width-narrow__view-comment-reply.light.png` |
| width=narrow, view=comment-resolved | dark | `DeskExplainerDiscussion/width-narrow__view-comment-resolved.dark.png` |
| width=narrow, view=comment-resolved | light | `DeskExplainerDiscussion/width-narrow__view-comment-resolved.light.png` |
| width=narrow, view=ask-agent | dark | `DeskExplainerDiscussion/width-narrow__view-ask-agent.dark.png` |
| width=narrow, view=ask-agent | light | `DeskExplainerDiscussion/width-narrow__view-ask-agent.light.png` |
| width=narrow, view=post-to-comment | dark | `DeskExplainerDiscussion/width-narrow__view-post-to-comment.dark.png` |
| width=narrow, view=post-to-comment | light | `DeskExplainerDiscussion/width-narrow__view-post-to-comment.light.png` |
| width=narrow, view=comment-posted | dark | `DeskExplainerDiscussion/width-narrow__view-comment-posted.dark.png` |
| width=narrow, view=comment-posted | light | `DeskExplainerDiscussion/width-narrow__view-comment-posted.light.png` |
| width=narrow, view=comment-copy | dark | `DeskExplainerDiscussion/width-narrow__view-comment-copy.dark.png` |
| width=narrow, view=comment-copy | light | `DeskExplainerDiscussion/width-narrow__view-comment-copy.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, explainer-entry=active)

## Token

`--accent`, `--accent-dim`, `--elevation-overlay`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-disabled`, `--fg-muted`, `--fg-on-accent`, `--fg-on-tile-2`, `--fill-diff-added`, `--fill-diff-removed`, `--fill-faint`, `--fill-regular`, `--fill-selected`, `--font-sans`, `--line-hair`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--surface-canvas`, `--surface-card`, `--surface-ground`, `--surface-pane`, `--surface-popover`, `--tile-2`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{wide}}`
  - component **DeskShell**
- main aria-label=“Explainer reader”
  - header
    - h1 “How retry works”
    - if `{{copy}}` “v5”
    - if `{{hasHistory}}`
      - button aria-label=“Version history, {{version}}” type=“button” “{{version}}”
    - “{{audience}}”
    - if `{{owner}}`
      - button type=“button” “Share”
  - if `{{copy}}`
    - “Made by Asha Mehta”
    - “Former member”
  - if `{{hasHistory}}` “3 of 12 source files changed”
  - article aria-label=“Explainer content”
    - “Dec 15, 2026”
    - h2 “How retry works”
    - p
      - “A request can time out after the server has already accepted it.”
      - mark “A retry uses the same request ID”
      - “so the server can return the original result without applying the work twice.”
    - if `{{showTextActions}}`
      - if `{{selectText}}`
        - div role=“group” aria-label=“Text selection actions”
          - if `{{owner}}`
            - button type=“button” “Ask”
          - if `{{shared}}`
            - button type=“button” “Comment”
      - each `{{markers}}` as `marker`
        - button aria-expanded=“{{marker.open}}” type=“button”
          - svg
          - “{{marker.label}}”
    - figure aria-label=“A timed-out request retries with the same ID”
      - “Send request”
      - “>”
      - “Wait for response”
      - “>”
      - “Retry with the same ID”
    - if `{{selectDiagram}}`
      - div role=“group” aria-label=“Diagram selection actions”
        - button type=“button” “Ask”
        - button type=“button” “Comment”
    - h3 “Keep the result”
    - p “The server keeps the result so it can return it if the same request comes back.”
  - if `{{showRail}}`
    - aside aria-label=“{{railLabel}}”
      - h2 “{{railLabel}}”
      - button aria-label=“Close {{railLabel}}” type=“button” “Close”
      - if `{{showFollowUp}}`
        - section aria-label=“Private follow-up”
          - h3 “{{followHeading}}”
          - “Only you”
          - p “"{{quote}}"”
          - if `{{anchorLost}}`
            - p “From v3. Original location unavailable in v5.”
          - if `{{fromComment}}`
            - blockquote aria-label=“Quoted Workspace comment”
              - p “Mina Chen commented in Payments”
              - p “"What happens if someone reuses an ID for a different request?"”
          - if `{{composer}}`
            - label “Your question”
            - textarea “{{question}}”
          - if `{{submitted}}`
            - p “{{question}}”
          - if `{{recipient}}`
            - p
              - “{{recipientLabel}}”
              - “{{recipient}}”
          - if `{{status}}`
            - div role=“status”
              - p “{{status}}”
              - if `{{details}}`
                - p “{{details}}”
          - if `{{answer}}`
            - h3 “Answer”
            - p “{{answer}}”
          - if `{{followActions}}`
            - each `{{followActions}}` as `action`
              - button type=“button” “{{action.label}}”
      - if `{{showComment}}`
        - section aria-label=“Workspace comment”
          - “MC”
          - h3 “{{commentHeading}}”
          - p “{{commentMeta}}”
          - p “"{{quote}}"”
          - if `{{anchorLost}}`
            - p “Original location unavailable in v5.”
          - if `{{commentVersion}}`
            - “From v3”
            - if `{{addressed}}` “Addressed in v5”
            - if `{{resolved}}` “Resolved”
          - if `{{commentText}}`
            - p “{{commentText}}”
          - if `{{replyVisible}}`
            - “AM”
            - “Asha Mehta”
            - p “Today, 11:15 AM”
            - p “{{replyText}}”
          - if `{{commentEditor}}`
            - label “{{editorLabel}}”
            - textarea “{{editorDraft}}”
          - each `{{commentActions}}` as `action`
            - button type=“button” “{{action.label}}”

## Copy

### Template

- “Explainer reader”
- “How retry works”
- “v5”
- “Version history, {{version}}”
- “Share”
- “Made by Asha Mehta”
- “Former member”
- “3 of 12 source files changed”
- “Explainer content”
- “Dec 15, 2026”
- “A request can time out after the server has already accepted it.”
- “A retry uses the same request ID”
- “so the server can return the original result without applying the work twice.”
- “Text selection actions”
- “Ask”
- “Comment”
- “A timed-out request retries with the same ID”
- “Send request”
- “>”
- “Wait for response”
- “Retry with the same ID”
- “Diagram selection actions”
- “Keep the result”
- “The server keeps the result so it can return it if the same request comes back.”
- “Close {{railLabel}}”
- “Close”
- “Private follow-up”
- “Only you”
- “"{{quote}}"”
- “From v3. Original location unavailable in v5.”
- “Quoted Workspace comment”
- “Mina Chen commented in Payments”
- “"What happens if someone reuses an ID for a different request?"”
- “Your question”
- “Answer”
- “Workspace comment”
- “MC”
- “Original location unavailable in v5.”
- “From v3”
- “Addressed in v5”
- “Resolved”
- “AM”
- “Asha Mehta”
- “Today, 11:15 AM”

### Script (default data and state-switched copy)

- “Queued”
- “The original conversation is finishing its current turn.”
- “Withdraw”
- “Waiting for Asha's Mac”
- “Your question will be sent when this computer comes online.”
- “Choose another computer”
- “Delivered”
- “Sent to the original conversation.”
- “Answered”
- “The server returns the saved result for that ID. The work is applied once.”
- “Original conversation”
- “Needs you”
- “Which caller should I use to trace a concrete example?”
- “Reply to agent”
- “Withdrawn”
- “This question was withdrawn before delivery.”
- “Failed”
- “Asha's Mac could not start the agent.”
- “Try again”
- “Reusing the same request ID returns the first result.”
- “New agent on Build Mac”
- “The server rejects the second request if its payload differs.”
- “Post to comment”
- “Follow-up”
- “M8 2.5l1.3 3.8L13 8l-3.7 1.3L8 13l-1.3-3.7L3 8l3.7-1.7z”
- “Comment”
- “M2.5 3.5h11v7.5H7l-3 2v-2H2.5z”
- “Cancel”
- “Send question”
- “Post comment”
- “Post reply”
- “Reopen”
- “Reply”
- “Ask agent”
- “Resolve”
- “Payments”
- “Only you”
- “Follow-ups”
- “Comments”
- “Ask about this”
- “Your question”
- “A retry uses the same request ID”
- “Why is it safe to use an existing ID?”
- “What happens if the first request already succeeded?”
- “Answer from”
- “Answered by”
- “Destination”
- “Trust this device to send a follow-up”
- “Open this Explainer on a device trusted by Asha's Mac.”
- “New comment”
- “Mina Chen”
- “Visible to Payments”
- “Today, 10:48 AM”
- “What happens if someone reuses an ID for a different request?”
- “The error case is covered in v5 now.”
- “Your comment”
- “Your reply”
- “Can we show how the server handles a reused ID?”
- “Could we also show the error code?”
