<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ChatToolRow chat tool row (ChatToolRow)

- Source: [ChatToolRow.dc.html](../ChatToolRow.dc.html)
- Source hash: `sha256:fa379a62c7fd72d0`
- Page title: Component · Chat tool row
- Group: Shared components
- Preview size: 640 × 360
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `kind` | enum | command / file / edit / search / thinking / other | "command" |
| `status` | enum | running / done / failed / interrupted | "done" |
| `expanded` | boolean | true / false | false |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| kind=command / file / edit / search / thinking / other, status=done, expanded=false | desktop | implemented | 0 |
| kind=command, status=running / failed / interrupted, expanded=false | desktop | implemented | 0 |
| kind=command / file / edit / search / thinking / other, status=done, expanded=true | desktop | implemented | 0 |
| kind=command, status=failed, expanded=true | desktop | implemented | 0 |
| kind=command / file / edit / search / thinking / other, status=done, expanded=false | web | implemented | 0 |
| kind=command, status=running / failed / interrupted, expanded=false | web | implemented | 0 |
| kind=command / file / edit / search / thinking / other, status=done, expanded=true | web | implemented | 0 |
| kind=command, status=failed, expanded=true | web | implemented | 0 |

State screenshots (run `pnpm design:render ChatToolRow` into `docs/design/export/ChatToolRow/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| kind=command, status=done, expanded=false | dark | `ChatToolRow/kind-command__status-done__expanded-false.dark.png` |
| kind=command, status=done, expanded=false | light | `ChatToolRow/kind-command__status-done__expanded-false.light.png` |
| kind=file, status=done, expanded=false | dark | `ChatToolRow/kind-file__status-done__expanded-false.dark.png` |
| kind=file, status=done, expanded=false | light | `ChatToolRow/kind-file__status-done__expanded-false.light.png` |
| kind=edit, status=done, expanded=false | dark | `ChatToolRow/kind-edit__status-done__expanded-false.dark.png` |
| kind=edit, status=done, expanded=false | light | `ChatToolRow/kind-edit__status-done__expanded-false.light.png` |
| kind=search, status=done, expanded=false | dark | `ChatToolRow/kind-search__status-done__expanded-false.dark.png` |
| kind=search, status=done, expanded=false | light | `ChatToolRow/kind-search__status-done__expanded-false.light.png` |
| kind=thinking, status=done, expanded=false | dark | `ChatToolRow/kind-thinking__status-done__expanded-false.dark.png` |
| kind=thinking, status=done, expanded=false | light | `ChatToolRow/kind-thinking__status-done__expanded-false.light.png` |
| kind=other, status=done, expanded=false | dark | `ChatToolRow/kind-other__status-done__expanded-false.dark.png` |
| kind=other, status=done, expanded=false | light | `ChatToolRow/kind-other__status-done__expanded-false.light.png` |
| kind=command, status=running, expanded=false | dark | `ChatToolRow/kind-command__status-running__expanded-false.dark.png` |
| kind=command, status=running, expanded=false | light | `ChatToolRow/kind-command__status-running__expanded-false.light.png` |
| kind=command, status=failed, expanded=false | dark | `ChatToolRow/kind-command__status-failed__expanded-false.dark.png` |
| kind=command, status=failed, expanded=false | light | `ChatToolRow/kind-command__status-failed__expanded-false.light.png` |
| kind=command, status=interrupted, expanded=false | dark | `ChatToolRow/kind-command__status-interrupted__expanded-false.dark.png` |
| kind=command, status=interrupted, expanded=false | light | `ChatToolRow/kind-command__status-interrupted__expanded-false.light.png` |
| kind=command, status=done, expanded=true | dark | `ChatToolRow/kind-command__status-done__expanded-true.dark.png` |
| kind=command, status=done, expanded=true | light | `ChatToolRow/kind-command__status-done__expanded-true.light.png` |
| kind=file, status=done, expanded=true | dark | `ChatToolRow/kind-file__status-done__expanded-true.dark.png` |
| kind=file, status=done, expanded=true | light | `ChatToolRow/kind-file__status-done__expanded-true.light.png` |
| kind=edit, status=done, expanded=true | dark | `ChatToolRow/kind-edit__status-done__expanded-true.dark.png` |
| kind=edit, status=done, expanded=true | light | `ChatToolRow/kind-edit__status-done__expanded-true.light.png` |
| kind=search, status=done, expanded=true | dark | `ChatToolRow/kind-search__status-done__expanded-true.dark.png` |
| kind=search, status=done, expanded=true | light | `ChatToolRow/kind-search__status-done__expanded-true.light.png` |
| kind=thinking, status=done, expanded=true | dark | `ChatToolRow/kind-thinking__status-done__expanded-true.dark.png` |
| kind=thinking, status=done, expanded=true | light | `ChatToolRow/kind-thinking__status-done__expanded-true.light.png` |
| kind=other, status=done, expanded=true | dark | `ChatToolRow/kind-other__status-done__expanded-true.dark.png` |
| kind=other, status=done, expanded=true | light | `ChatToolRow/kind-other__status-done__expanded-true.light.png` |
| kind=command, status=failed, expanded=true | dark | `ChatToolRow/kind-command__status-failed__expanded-true.dark.png` |
| kind=command, status=failed, expanded=true | light | `ChatToolRow/kind-command__status-failed__expanded-true.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--danger`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-subtle`, `--fill-diff-added`, `--fill-diff-removed`, `--fill-faint`, `--fill-hover`, `--fill-segment`, `--font-mono`, `--font-sans`, `--line`, `--line-hair`, `--radius-capsule`, `--radius-row`, `--status-active`, `--surface-card`, `--syntax-`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- button aria-expanded=“{{expandedAttr}}” type=“button”
  - svg
  - if `{{isCommand}}`
    - svg
  - if `{{isFile}}`
    - svg
  - if `{{isEdit}}`
    - svg
  - if `{{isSearch}}`
    - svg
  - if `{{isThinking}}`
    - svg
  - if `{{isOther}}`
    - svg
  - if `{{isRunning}}`
    - svg
  - “{{label}}”
  - “{{summary}}”
  - if `{{hasCounts}}`
    - “+4”
    - “−2”
  - “{{statusText}}”
- if `{{hasPreview}}`
  - div role=“region” aria-label=“Changes, first 6 lines”
    - each `{{preview}}` as `l`
      - “{{l.num}}”
      - “{{l.sign}}”
      - each `{{l.toks}}` as `k` “{{k.t}}”
    - button type=“button” “Show 4 more lines”
- if `{{expanded}}`
  - if `{{isThinking}}`
    - each `{{thoughts}}` as `p`
      - p “{{p}}”
  - if `{{hasBlock}}`
    - div role=“region” aria-label=“{{blockLabel}}”
      - each `{{lines}}` as `l`
        - if `{{l.hasNum}}` “{{l.num}}”
        - if `{{l.hasSign}}` “{{l.sign}}”
        - each `{{l.toks}}` as `k` “{{k.t}}”
    - if `{{footFailed}}` “{{footLead}}”
    - if `{{footPlain}}` “{{footLead}}”
    - “{{footRest}}”
    - if `{{hasAction}}`
      - button type=“button” “{{action}}”

## Copy

### Template

- “+4”
- “−2”
- “Changes, first 6 lines”
- “Show 4 more lines”

### Script (default data and state-switched copy)

- “pnpm check”
- “Read”
- “Edit”
- “Search”
- “Thinking…”
- “Thinking · 12s”
- “WebFetch”
- “lint ✓ · types ✓ · boundaries ✓ · 412 passed”
- “Running · 14 s”
- “Exit 1 · 3 tests failed”
- “Interrupted”
- “apps/web/src/ui/chat-thread.tsx · 212 lines”
- “apps/web/src/ui/chat-tool.tsx · File not found”
- “apps/web/src/ui/chat-thread.tsx · Interrupted”
- “apps/web/src/ui/chat-thread.tsx · Text to replace not found”
- “"ChatTool" in apps/web · 7 matches in 3 files”
- “"ChatTool" in apps/web”
- “"ChatTool(" · Invalid pattern”
- “"ChatTool" in apps/web · Interrupted”
- “code.claude.com/docs/en/hooks · 200 · 18 KB”
- “code.claude.com/docs/en/hooks · Timed out after 30 s”
- “code.claude.com/docs/en/hooks · Interrupted”
- “Tool output”
- “Command output”
- “FAIL”
- “apps/web/src/ui/chat-thread.test.tsx ›”
- “> vitest run”
- “shows failed status”
- “keeps interrupted rows collapsed”
- “reads status to screen readers”
- “Tests 3 failed \| 409 passed (412)”
- “Exit 1”
- “· 21 s”
- “Show all 64 lines”
- “> eslint . && tsc -b && pnpm boundaries”
- “lint ✓ 0 problems”
- “types ✓ 0 errors”
- “boundaries ✓ 0 violations”
- “Test Files 96 passed (96)”
- “Tests 412 passed (412)”
- “Exit 0”
- “· 38 s”
- “Show all 412 lines”
- “No output yet”
- “Stopped before it finished”
- “Running”
- “· 14 s”
- “File excerpt”
- “ChevronRight”
- “"lucide-react"”
- “ChatToolStatus”
- “"running"”
- “"done"”
- “ChatTool”
- “"command"”
- “"file"”
- “"thinking"”
- “Lines 12–20 of 212”
- “Open file”
- “Changes”
- “export interface ChatTool {”
- “Open diff”
- “Search results”
- “apps/web/src/ui/chat-thread.tsx · 4”
- “export interface”
- “apps/web/src/ui/chat-thread.test.tsx · 2”
- “Show all”
- “Tool input and output”
- “Input”
- “"https://code.claude.com/docs/en/hooks"”
- “"Which hook events receive session_id?"”
- “Output”
- “Every hook event receives session_id and transcript_path in its JSON input…”
- “Failed”
- “Done”
- “The failing tests expect a status on every tool row, but the transcript adapter only sets it when a tool result arrives. A tool cut off by an interrupted turn never gets one.”
- “Default to interrupted when the turn ends without a result, then rerun the three tests.”
