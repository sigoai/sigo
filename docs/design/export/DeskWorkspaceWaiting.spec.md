<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Someone waits in Workspaces (DeskWorkspaceWaiting)

- Source: [DeskWorkspaceWaiting.dc.html](../DeskWorkspaceWaiting.dc.html)
- Source hash: `sha256:4d73a0220835132d`
- Page title: Desktop · Someone waits in Workspaces
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | invitation / overQuota / accessRequest / transfer / explainerRequest / update / mention / assignment / review / document-mention | "invitation" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=invitation / overQuota / accessRequest / transfer / update | desktop | partial | 1 |
| platform=desktop, state=explainerRequest | desktop | not-started | 0 |
| platform=web, state=invitation / overQuota / accessRequest / transfer / update | web | partial | 1 |
| platform=web, state=explainerRequest | web | not-started | 0 |
| state=mention, platform=desktop | desktop | partial | 2 |
| state=assignment, platform=desktop | desktop | partial | 2 |
| state=document-mention, platform=desktop | desktop | partial | 2 |
| state=mention, platform=web | web | partial | 2 |
| state=assignment, platform=web | web | partial | 2 |
| state=document-mention, platform=web | web | partial | 2 |
| state=review, platform=desktop | desktop | partial | 0 |
| state=review, platform=web | web | partial | 0 |

State screenshots (run `pnpm design:render DeskWorkspaceWaiting` into `docs/design/export/DeskWorkspaceWaiting/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=invitation | dark | `DeskWorkspaceWaiting/platform-desktop__state-invitation.dark.png` |
| platform=desktop, state=invitation | light | `DeskWorkspaceWaiting/platform-desktop__state-invitation.light.png` |
| platform=desktop, state=overQuota | dark | `DeskWorkspaceWaiting/platform-desktop__state-overQuota.dark.png` |
| platform=desktop, state=overQuota | light | `DeskWorkspaceWaiting/platform-desktop__state-overQuota.light.png` |
| platform=desktop, state=accessRequest | dark | `DeskWorkspaceWaiting/platform-desktop__state-accessRequest.dark.png` |
| platform=desktop, state=accessRequest | light | `DeskWorkspaceWaiting/platform-desktop__state-accessRequest.light.png` |
| platform=desktop, state=transfer | dark | `DeskWorkspaceWaiting/platform-desktop__state-transfer.dark.png` |
| platform=desktop, state=transfer | light | `DeskWorkspaceWaiting/platform-desktop__state-transfer.light.png` |
| platform=desktop, state=update | dark | `DeskWorkspaceWaiting/platform-desktop__state-update.dark.png` |
| platform=desktop, state=update | light | `DeskWorkspaceWaiting/platform-desktop__state-update.light.png` |
| platform=desktop, state=explainerRequest | dark | `DeskWorkspaceWaiting/platform-desktop__state-explainerRequest.dark.png` |
| platform=desktop, state=explainerRequest | light | `DeskWorkspaceWaiting/platform-desktop__state-explainerRequest.light.png` |
| platform=web, state=invitation | dark | `DeskWorkspaceWaiting/platform-web__state-invitation.dark.png` |
| platform=web, state=invitation | light | `DeskWorkspaceWaiting/platform-web__state-invitation.light.png` |
| platform=web, state=overQuota | dark | `DeskWorkspaceWaiting/platform-web__state-overQuota.dark.png` |
| platform=web, state=overQuota | light | `DeskWorkspaceWaiting/platform-web__state-overQuota.light.png` |
| platform=web, state=accessRequest | dark | `DeskWorkspaceWaiting/platform-web__state-accessRequest.dark.png` |
| platform=web, state=accessRequest | light | `DeskWorkspaceWaiting/platform-web__state-accessRequest.light.png` |
| platform=web, state=transfer | dark | `DeskWorkspaceWaiting/platform-web__state-transfer.dark.png` |
| platform=web, state=transfer | light | `DeskWorkspaceWaiting/platform-web__state-transfer.light.png` |
| platform=web, state=update | dark | `DeskWorkspaceWaiting/platform-web__state-update.dark.png` |
| platform=web, state=update | light | `DeskWorkspaceWaiting/platform-web__state-update.light.png` |
| platform=web, state=explainerRequest | dark | `DeskWorkspaceWaiting/platform-web__state-explainerRequest.dark.png` |
| platform=web, state=explainerRequest | light | `DeskWorkspaceWaiting/platform-web__state-explainerRequest.light.png` |
| platform=desktop, state=mention | dark | `DeskWorkspaceWaiting/platform-desktop__state-mention.dark.png` |
| platform=desktop, state=mention | light | `DeskWorkspaceWaiting/platform-desktop__state-mention.light.png` |
| platform=desktop, state=assignment | dark | `DeskWorkspaceWaiting/platform-desktop__state-assignment.dark.png` |
| platform=desktop, state=assignment | light | `DeskWorkspaceWaiting/platform-desktop__state-assignment.light.png` |
| platform=desktop, state=document-mention | dark | `DeskWorkspaceWaiting/platform-desktop__state-document-mention.dark.png` |
| platform=desktop, state=document-mention | light | `DeskWorkspaceWaiting/platform-desktop__state-document-mention.light.png` |
| platform=web, state=mention | dark | `DeskWorkspaceWaiting/platform-web__state-mention.dark.png` |
| platform=web, state=mention | light | `DeskWorkspaceWaiting/platform-web__state-mention.light.png` |
| platform=web, state=assignment | dark | `DeskWorkspaceWaiting/platform-web__state-assignment.dark.png` |
| platform=web, state=assignment | light | `DeskWorkspaceWaiting/platform-web__state-assignment.light.png` |
| platform=web, state=document-mention | dark | `DeskWorkspaceWaiting/platform-web__state-document-mention.dark.png` |
| platform=web, state=document-mention | light | `DeskWorkspaceWaiting/platform-web__state-document-mention.light.png` |
| platform=desktop, state=review | dark | `DeskWorkspaceWaiting/platform-desktop__state-review.dark.png` |
| platform=desktop, state=review | light | `DeskWorkspaceWaiting/platform-desktop__state-review.light.png` |
| platform=web, state=review | dark | `DeskWorkspaceWaiting/platform-web__state-review.dark.png` |
| platform=web, state=review | light | `DeskWorkspaceWaiting/platform-web__state-review.light.png` |

## Shared components

- **DeskTaskList** (theme={{theme}}, platform={{platform}})
- **DeskExplainerList** (theme={{theme}}, view=mine)
- **MarkIcon** (theme={{theme}}, platform=desk, who=person, letter={{letter}}, size=18)

## Token

`--elevation-composer`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--font-sans`, `--radius-capsule`, `--radius-panel`, `--surface-float`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{tasks}}`
  - component **DeskTaskList**
- if `{{explainers}}`
  - component **DeskExplainerList**
- section
  - header
    - component **MarkIcon**
    - “{{who}}”
    - “{{place}}”
    - “{{time}}”
  - h2 “{{ask}}”
  - if `{{about}}`
    - p “{{about}}”
  - footer
    - each `{{buttons}}` as `b`
      - button type=“button” “{{b.text}}”
    - if `{{role}}`
      - button aria-label=“Role: {{role}}” type=“button”
        - “{{role}}”
        - svg
    - if `{{later}}`
      - button type=“button” “Later”

## Copy

### Template

- “Role: {{role}}”
- “Later”

### Script (default data and state-switched copy)

- “Leen”
- “invited you”
- “Join Payments?”
- “You will be a Member and see its Tasks, Projects and Documents.”
- “Join”
- “Decline”
- “Free includes one shared Workspace, and you are already in Design Crit.”
- “Upgrade to join”
- “Ken”
- “opened a link to a Task”
- “Let Ken into Design Crit?”
- “Ken will see all of its Tasks, Projects and Documents.”
- “Approve”
- “Member”
- “Ana”
- “owns Design Crit”
- “Take over Design Crit?”
- “Ana wants you to be its Owner.”
- “Review”
- “opened a link to an Explainer”
- “Let Leen read “How a terminal reaches your phone”?”
- “It is private. Leen would be able to read it and add comments.”
- “Allow”
- “Leen is now the Owner of Side project”
- “It runs on Leen’s plan. You stay a Member and keep your access.”
- “Got it”
- “mentioned you in PAY-41”
- “Fix Safari pay click”
- ““@zio-314 does that settle it for you?””
- “Open”
- “Mei”
- “gave you PAY-46”
- “Apple Pay on web checkout”
- “Claude Code”
- “delivered PAY-41”
- “The result waits for your review.”
- “mentioned you in a Document”
- “Checkout runbook”
- ““@zio-314 can you check this in Safari 17.2?””
