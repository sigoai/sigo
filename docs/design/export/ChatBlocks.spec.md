<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ChatBlocks chat message blocks (ChatBlocks)

- Source: [ChatBlocks.dc.html](../ChatBlocks.dc.html)
- Source hash: `sha256:583f8650e49145ef`
- Page title: Component · Chat message blocks
- Group: Shared components
- Preview size: 640 × 580
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `block` | enum | markdown / attachments / notices / subagent / background / messages / turn / detailed | "markdown" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| block=markdown | desktop | implemented | 0 |
| block=notices | desktop | partial | 0 |
| block=turn | desktop | implemented | 0 |
| block=background | desktop | implemented | 1 |
| block=subagent | desktop | implemented | 0 |
| block=attachments | desktop | implemented | 0 |
| block=messages | desktop | not-started | 0 |
| block=detailed | desktop | implemented | 0 |
| block=markdown | web | implemented | 0 |
| block=notices | web | partial | 0 |
| block=turn | web | implemented | 0 |
| block=background | web | implemented | 1 |
| block=subagent | web | implemented | 0 |
| block=attachments | web | implemented | 0 |
| block=messages | web | not-started | 0 |
| block=detailed | web | implemented | 0 |

State screenshots (run `pnpm design:render ChatBlocks` into `docs/design/export/ChatBlocks/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| block=markdown | dark | `ChatBlocks/block-markdown.dark.png` |
| block=markdown | light | `ChatBlocks/block-markdown.light.png` |
| block=notices | dark | `ChatBlocks/block-notices.dark.png` |
| block=notices | light | `ChatBlocks/block-notices.light.png` |
| block=turn | dark | `ChatBlocks/block-turn.dark.png` |
| block=turn | light | `ChatBlocks/block-turn.light.png` |
| block=background | dark | `ChatBlocks/block-background.dark.png` |
| block=background | light | `ChatBlocks/block-background.light.png` |
| block=subagent | dark | `ChatBlocks/block-subagent.dark.png` |
| block=subagent | light | `ChatBlocks/block-subagent.light.png` |
| block=attachments | dark | `ChatBlocks/block-attachments.dark.png` |
| block=attachments | light | `ChatBlocks/block-attachments.light.png` |
| block=messages | dark | `ChatBlocks/block-messages.dark.png` |
| block=messages | light | `ChatBlocks/block-messages.light.png` |
| block=detailed | dark | `ChatBlocks/block-detailed.dark.png` |
| block=detailed | light | `ChatBlocks/block-detailed.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--danger`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-subtle`, `--fill-faint`, `--fill-regular`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-hair`, `--radius-bubble`, `--radius-capsule`, `--radius-inner`, `--radius-row`, `--status-active`, `--status-done`, `--status-idle`, `--surface-card`, `--surface-ground`, `--syntax-`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{isMarkdown}}`
  - “Why do tool rows lose their status after I press esc?”
  - article
    - p
      - “Found it. The transcript adapter drops”
      - code “tool_result”
      - “blocks that arrive after an interrupt, so the row never gets a status. The mapping rules are in”
      - a “ADR-0012”
      - “.”
    - h2 “What changed”
    - ul
      - li
        - “A turn that ends without a result marks its tools”
        - code “interrupted”
      - li
        - code “is_error”
        - “results map to”
        - code “failed”
    - “ts”
    - button aria-label=“Copy code” type=“button”
      - svg
      - “Copy”
    - pre
      - code
        - each `{{codeLines}}` as `l`
          - each `{{l}}` as `k` “{{k.t}}”
    - table
      - “Status”
      - “Dot”
      - “Reaches Inbox”
      - “Running”
      - “Amber”
      - “No”
      - “Failed”
      - “Danger”
      - “No”
      - “Interrupted”
      - “Hollow ring”
      - “No”
    - “Interrupted is not an error: you stopped the turn.”
    - ol
      - li
        - “Run”
        - code “pnpm check”
      - li “Tick acceptance in SIGO-490”
- if `{{isAttachments}}`
  - “Compare”
  - svg
  - “chat-thread.tsx”
  - “with”
  - svg
  - “ChatThread.dc.html”
  - “and list what the board has that the code doesn't.”
  - p “The board has failed and interrupted tool rows and a designed expanded body; the code renders only finished rows and raw text when expanded.”
  - div role=“group” aria-label=“2 images”
    - each `{{images}}` as `im`
      - svg role=“img” aria-label=“{{im.label}}”
  - “The tool row clips here, in both themes.”
- if `{{isNotices}}`
  - p “Transcript adapter and hook are merged. Moving on to the tool rows.”
  - button aria-expanded=“true” type=“button”
    - “Context compacted · from 120k tokens · 12:40”
    - svg
  - section aria-label=“Summary kept after compaction”
    - p
      - “Working on the SIGO-490 Chat view. Done: transcript adapter,”
      - code “useConversation”
      - “hook. Next: tool row states and failure copy. The user wants danger, not Needs you, for failed tools.”
  - “Keep going with the tool rows”
  - p
    - “Adding the failed state to”
    - code “ToolRow”
    - “, starting with”
  - div role=“note”
    - svg
    - “Interrupted”
    - “12:44”
  - “Use danger for the dot, not the attention colour”
  - div role=“note”
    - svg
    - “API error · Overloaded”
    - “· Retrying in 8s, attempt 2 of 10”
    - “12:45”
  - div role=“note”
    - svg
    - “/model”
    - “· Set model to Opus 5.5”
    - “12:46”
  - div role=“note”
    - svg
    - “Stop hook”
    - “· pnpm format · Formatted 2 files”
    - “12:47”
  - div role=“note”
    - svg
    - “Message blocked by a hook”
    - “· The message names a secrets file”
    - “12:48”
  - div role=“note”
    - svg
    - “/cost”
    - “12:49”
  - pre “Total duration (API): 6m 12s Total duration (wall): 41m 3s Total code changes: 212 lines added, 38 lines removed”
- if `{{isSubagent}}`
  - p “Splitting the audit across two subagents.”
  - section aria-label=“Subagent Explore, running”
    - button aria-expanded=“false” type=“button”
      - svg
      - svg
      - “Explore”
      - “Find every record kind Claude Code writes to transcripts”
      - “4 tools · 31s”
    - p
      - “Search”
      - “"type":”
      - “in ~/.claude/projects”
  - section aria-label=“Subagent Review, done”
    - button aria-expanded=“true” type=“button”
      - svg
      - svg
      - “Review”
      - “Check ChatThread against its board”
      - “6 tools · 1m 12s”
    - each `{{nested}}` as `n`
      - “{{n.label}}”
      - “{{n.summary}}”
    - button type=“button” “3 more tools”
    - “Result”
    - p “Board and code match except the tool row: the code has no failed or interrupted state, and expanded rows show raw text instead of a code surface.”
- if `{{isBackground}}`
  - p “Starting two background agents. I'll keep going on the tool rows meanwhile.”
  - section aria-label=“Background subagent Explore, running”
    - button aria-expanded=“false” type=“button”
      - svg
      - svg
      - “Explore”
      - “Find every record kind Claude Code writes to transcripts”
      - “Background · 9 tools · 2 m”
    - p
      - “Read”
      - “subagents/agent-a443.meta.json”
  - section aria-label=“Background subagent Review, done”
    - button aria-expanded=“false” type=“button”
      - svg
      - svg
      - “Review”
      - “Check ChatThread against its board”
      - “Background · 6 tools · 1m 12s”
    - p
      - “Finished at 12:48 ·”
      - a “Result below”
  - p
    - “Meanwhile, the failed state goes into”
    - code “ToolRow”
    - “.”
  - button aria-expanded=“false” type=“button”
    - svg
    - svg
    - “Edit”
    - “apps/web/src/ui/chat-thread.tsx”
    - “+4”
    - “−2”
  - section aria-label=“Review finished”
    - div role=“note”
      - svg
      - “Review finished”
      - “· in the background, 1m 12s”
      - “12:48”
    - p “Board and code match except the tool row: the code has no failed or interrupted state, and expanded rows show raw text instead of a code surface.”
  - p “Review confirms the gap I'm fixing. Interrupted comes next.”
- if `{{isTurn}}`
  - “Find why tool rows lose their status after a reload, and fix it.”
  - “09:42”
  - button aria-label=“Copy message” type=“button”
    - svg
  - p “Looking at where the adapter sets a call's status.”
  - button aria-expanded=“false” type=“button”
    - “Ran 3 commands, read 2 files, searched for 1 pattern (1 failed)”
    - svg
  - p
    - “Fixed. The transcript adapter set a status only when a tool result arrived, so a call cut off by a reload had none. It now reads as”
    - code “interrupted”
    - “, and the three failing tests pass.”
  - button aria-label=“Copy message” type=“button”
    - svg
  - “09:46 · Worked 4m 12s”
- if `{{isDetailed}}`
  - “Find why tool rows lose their status after a reload, and fix it.”
  - section aria-label=“Thinking”
    - button aria-expanded=“true” type=“button”
      - “Thought for 8s”
      - svg
    - p “A call's status comes from its result. If the session reloads before the result arrives, nothing sets it, so the row has none. Check where the adapter reads results.”
  - p “Looking at where the adapter sets a call's status.”
  - each `{{calls}}` as `c`
    - button aria-expanded=“true” type=“button”
      - “{{c.verb}}”
      - “{{c.what}}”
      - “{{c.failed}}”
      - svg
    - pre “{{c.result}}”
  - p
    - “Fixed. The transcript adapter set a status only when a tool result arrived, so a call cut off by a reload had none. It now reads as”
    - code “interrupted”
    - “, and the three failing tests pass.”
- if `{{isMessages}}`
  - p “Splitting this: an explorer maps the rollout format while a worker drafts the adapter.”
  - section aria-label=“Subagent explorer, done”
    - button aria-expanded=“false” type=“button”
      - svg
      - svg
      - “explorer”
      - “Map how rollouts record subagents”
      - “14 tools · 41s”
    - p “Replied to the main agent · 12:31”
  - section aria-label=“Subagent worker, running”
    - button aria-expanded=“false” type=“button”
      - svg
      - svg
      - “worker”
      - “Draft the Codex subagent adapter”
      - “6 tools · 1m 05s”
    - p
      - “exec”
      - “pnpm vitest run codex-rollout”
  - button aria-expanded=“false” type=“button”
    - svg
    - svg
    - “Sent to worker”
    - “Find child rollouts by parent_thread_id; never match by time”
  - button aria-expanded=“true” type=“button”
    - svg
    - svg
    - “explorer replied”
    - “after 41s”
  - p “Child rollouts start with a thread_spawn record: parent thread, depth, role and nickname. The parent logs spawn, send and wait calls, so every row can name its agent.”
  - button aria-expanded=“false” type=“button”
    - svg
    - svg
    - “Stopped waiting for worker”
    - “after 30s”
  - p “The worker is still going. Writing the fixture while it finishes.”
  - button aria-expanded=“false” type=“button”
    - svg
    - svg
    - “Waiting for worker”
    - “12s”

## Copy

### Template

- “Why do tool rows lose their status after I press esc?”
- “Found it. The transcript adapter drops”
- “tool_result”
- “blocks that arrive after an interrupt, so the row never gets a status. The mapping rules are in”
- “ADR-0012”
- “.”
- “What changed”
- “A turn that ends without a result marks its tools”
- “interrupted”
- “is_error”
- “results map to”
- “failed”
- “ts”
- “Copy code”
- “Copy”
- “Status”
- “Dot”
- “Reaches Inbox”
- “Running”
- “Amber”
- “No”
- “Failed”
- “Danger”
- “Interrupted”
- “Hollow ring”
- “Interrupted is not an error: you stopped the turn.”
- “Run”
- “pnpm check”
- “Tick acceptance in SIGO-490”
- “Compare”
- “chat-thread.tsx”
- “with”
- “ChatThread.dc.html”
- “and list what the board has that the code doesn't.”
- “The board has failed and interrupted tool rows and a designed expanded body; the code renders only finished rows and raw text when expanded.”
- “2 images”
- “The tool row clips here, in both themes.”
- “Transcript adapter and hook are merged. Moving on to the tool rows.”
- “Context compacted · from 120k tokens · 12:40”
- “Summary kept after compaction”
- “Working on the SIGO-490 Chat view. Done: transcript adapter,”
- “useConversation”
- “hook. Next: tool row states and failure copy. The user wants danger, not Needs you, for failed tools.”
- “Keep going with the tool rows”
- “Adding the failed state to”
- “ToolRow”
- “, starting with”
- “12:44”
- “Use danger for the dot, not the attention colour”
- “API error · Overloaded”
- “· Retrying in 8s, attempt 2 of 10”
- “12:45”
- “/model”
- “· Set model to Opus 5.5”
- “12:46”
- “Stop hook”
- “· pnpm format · Formatted 2 files”
- “12:47”
- “Message blocked by a hook”
- “· The message names a secrets file”
- “12:48”
- “/cost”
- “12:49”
- “Total duration (API): 6m 12s Total duration (wall): 41m 3s Total code changes: 212 lines added, 38 lines removed”
- “Splitting the audit across two subagents.”
- “Subagent Explore, running”
- “Explore”
- “Find every record kind Claude Code writes to transcripts”
- “4 tools · 31s”
- “Search”
- “"type":”
- “in ~/.claude/projects”
- “Subagent Review, done”
- “Review”
- “Check ChatThread against its board”
- “6 tools · 1m 12s”
- “3 more tools”
- “Result”
- “Board and code match except the tool row: the code has no failed or interrupted state, and expanded rows show raw text instead of a code surface.”
- “Starting two background agents. I'll keep going on the tool rows meanwhile.”
- “Background subagent Explore, running”
- “Background · 9 tools · 2 m”
- “Read”
- “subagents/agent-a443.meta.json”
- “Background subagent Review, done”
- “Background · 6 tools · 1m 12s”
- “Finished at 12:48 ·”
- “Result below”
- “Meanwhile, the failed state goes into”
- “Edit”
- “apps/web/src/ui/chat-thread.tsx”
- “+4”
- “−2”
- “Review finished”
- “· in the background, 1m 12s”
- “Review confirms the gap I'm fixing. Interrupted comes next.”
- “Find why tool rows lose their status after a reload, and fix it.”
- “09:42”
- “Copy message”
- “Looking at where the adapter sets a call's status.”
- “Ran 3 commands, read 2 files, searched for 1 pattern (1 failed)”
- “Fixed. The transcript adapter set a status only when a tool result arrived, so a call cut off by a reload had none. It now reads as”
- “, and the three failing tests pass.”
- “09:46 · Worked 4m 12s”
- “Thinking”
- “Thought for 8s”
- “A call's status comes from its result. If the session reloads before the result arrives, nothing sets it, so the row has none. Check where the adapter reads results.”
- “Splitting this: an explorer maps the rollout format while a worker drafts the adapter.”
- “Subagent explorer, done”
- “explorer”
- “Map how rollouts record subagents”
- “14 tools · 41s”
- “Replied to the main agent · 12:31”
- “Subagent worker, running”
- “worker”
- “Draft the Codex subagent adapter”
- “6 tools · 1m 05s”
- “exec”
- “pnpm vitest run codex-rollout”
- “Sent to worker”
- “Find child rollouts by parent_thread_id; never match by time”
- “explorer replied”
- “after 41s”
- “Child rollouts start with a thread_spawn record: parent thread, depth, role and nickname. The parent logs spawn, send and wait calls, so every row can name its agent.”
- “Stopped waiting for worker”
- “after 30s”
- “The worker is still going. Writing the fixture while it finishes.”
- “Waiting for worker”
- “12s”

### Script (default data and state-switched copy)

- “ToolResult”
- “"interrupted"”
- “"failed"”
- “"done"”
- “Pasted image 1 of 2, dark theme”
- “Pasted image 2 of 2, light theme”
- “Read”
- “Searched”
- “Ran”
- “pnpm vitest run claude-transcript”
- “Exit 1”
- “FAIL claude-transcript.server.test.ts (3 failed) Tests 3 failed \| 41 passed (44)”
- “Tests 44 passed (44)”
- “apps/web/src/ui/chat-thread.tsx · 212 lines”
- “docs/design/ChatThread.dc.html · 102 lines”
- “rg -n requestMode apps/web”
