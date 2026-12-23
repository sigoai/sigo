<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · Join a Workspace (WebWorkspaceJoin)

- Source: [WebWorkspaceJoin.dc.html](../WebWorkspaceJoin.dc.html)
- Source hash: `sha256:32302bcb30cbed75`
- Page title: Web · Join a Workspace
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `state` | enum | invitation / link / signedOut / otherAccount / upgrade / joining / failed / ended / asked | "invitation" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=signedOut / invitation / otherAccount / upgrade / ended | web | implemented | 0 |
| state=link | web | implemented | 0 |
| state=signedOut / invitation / otherAccount / upgrade / ended | desktop | implemented | 0 |
| state=link | desktop | implemented | 0 |
| state=joining / failed / asked | desktop | not-started | 0 |
| state=joining / failed / asked | web | not-started | 0 |

State screenshots (run `pnpm design:render WebWorkspaceJoin` into `docs/design/export/WebWorkspaceJoin/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=signedOut | dark | `WebWorkspaceJoin/state-signedOut.dark.png` |
| state=signedOut | light | `WebWorkspaceJoin/state-signedOut.light.png` |
| state=invitation | dark | `WebWorkspaceJoin/state-invitation.dark.png` |
| state=invitation | light | `WebWorkspaceJoin/state-invitation.light.png` |
| state=otherAccount | dark | `WebWorkspaceJoin/state-otherAccount.dark.png` |
| state=otherAccount | light | `WebWorkspaceJoin/state-otherAccount.light.png` |
| state=upgrade | dark | `WebWorkspaceJoin/state-upgrade.dark.png` |
| state=upgrade | light | `WebWorkspaceJoin/state-upgrade.light.png` |
| state=ended | dark | `WebWorkspaceJoin/state-ended.dark.png` |
| state=ended | light | `WebWorkspaceJoin/state-ended.light.png` |
| state=link | dark | `WebWorkspaceJoin/state-link.dark.png` |
| state=link | light | `WebWorkspaceJoin/state-link.light.png` |
| state=joining | dark | `WebWorkspaceJoin/state-joining.dark.png` |
| state=joining | light | `WebWorkspaceJoin/state-joining.light.png` |
| state=failed | dark | `WebWorkspaceJoin/state-failed.dark.png` |
| state=failed | light | `WebWorkspaceJoin/state-failed.light.png` |
| state=asked | dark | `WebWorkspaceJoin/state-asked.dark.png` |
| state=asked | light | `WebWorkspaceJoin/state-asked.light.png` |

## Shared components

Does not reference shared components.

## Token

`--danger`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-on-primary`, `--fg-subtle`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--font-sans`, `--line`, `--radius-capsule`, `--radius-card`, `--surface-ground`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main
  - header
    - svg
    - “Sigo”
    - if `{{account}}` “{{account}}”
  - h1 “{{title}}”
  - p “{{body}}”
  - if `{{problem}}`
    - p role=“alert” “{{problem}}”
  - if `{{signIn}}`
    - button type=“button”
      - svg
      - “Continue with GitHub”
    - button type=“button”
      - svg
      - “Continue with Google”
  - if `{{action}}`
    - button type=“button”
      - if `{{busy}}`
        - svg
      - “{{action}}”
    - if `{{second}}`
      - button type=“button” “{{second}}”

## Copy

### Template

- “Sigo”
- “Continue with GitHub”
- “Continue with Google”

### Script (default data and state-switched copy)

- “You will see its Tasks, Projects and Documents.”
- “Join Payments?”
- “Leen invited you as a Member.”
- “Join Payments”
- “Decline”
- “This link lets you in as a Member.”
- “Leen invited zio@example.com. Sign in to join.”
- “Leen invited zio@example.com, and you are signed in as zio.work@example.com.”
- “Join as zio.work@example.com”
- “Use another account”
- “zio.work@example.com”
- “Free includes one shared Workspace, and you are already in Design Crit.”
- “Upgrade to join”
- “Joining…”
- “You have not joined yet. Sigo could not be reached. Try again.”
- “This invitation has ended”
- “Ask to join, and someone in the Workspace will answer.”
- “Ask to join”
- “You asked to join”
- “When someone answers, you get an email and see it in Workspaces.”
- “Go to Workspaces”
- “Take it back”
- “zio@example.com”
- “btn primary”
