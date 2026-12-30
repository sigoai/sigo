<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Lark and Workspace access (DeskLarkAccess)

- Source: [DeskLarkAccess.dc.html](../DeskLarkAccess.dc.html)
- Source hash: `sha256:07cb8090aa67b8ed`
- Page title: Desktop · Lark and Workspace access
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: light / dark

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | light / dark | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | reminder / deadline / paused / checking / slow / cancelled / failed / offline / restored / invitation / link / guest / ask / verified / requesting / requested / requestFailed / automatic / joining / joined / expired / wrongCompany / removalNotice / removed | "reminder" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=reminder / deadline / paused / checking / slow / cancelled / failed / offline / restored | desktop | not-started | 0 |
| platform=desktop, state=invitation / link / guest / ask / verified / requesting / requested / requestFailed / automatic / joining / joined / expired / wrongCompany | desktop | not-started | 0 |
| platform=desktop, state=removalNotice / removed | desktop | not-started | 0 |
| platform=web, state=reminder / deadline / paused / checking / slow / cancelled / failed / offline / restored | web | not-started | 0 |
| platform=web, state=invitation / link / guest / ask / verified / requesting / requested / requestFailed / automatic / joining / joined / expired / wrongCompany | web | not-started | 0 |
| platform=web, state=removalNotice / removed | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskLarkAccess` into `docs/design/export/DeskLarkAccess/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=reminder | light | `DeskLarkAccess/platform-desktop__state-reminder.light.png` |
| platform=desktop, state=reminder | dark | `DeskLarkAccess/platform-desktop__state-reminder.dark.png` |
| platform=desktop, state=deadline | light | `DeskLarkAccess/platform-desktop__state-deadline.light.png` |
| platform=desktop, state=deadline | dark | `DeskLarkAccess/platform-desktop__state-deadline.dark.png` |
| platform=desktop, state=paused | light | `DeskLarkAccess/platform-desktop__state-paused.light.png` |
| platform=desktop, state=paused | dark | `DeskLarkAccess/platform-desktop__state-paused.dark.png` |
| platform=desktop, state=checking | light | `DeskLarkAccess/platform-desktop__state-checking.light.png` |
| platform=desktop, state=checking | dark | `DeskLarkAccess/platform-desktop__state-checking.dark.png` |
| platform=desktop, state=slow | light | `DeskLarkAccess/platform-desktop__state-slow.light.png` |
| platform=desktop, state=slow | dark | `DeskLarkAccess/platform-desktop__state-slow.dark.png` |
| platform=desktop, state=cancelled | light | `DeskLarkAccess/platform-desktop__state-cancelled.light.png` |
| platform=desktop, state=cancelled | dark | `DeskLarkAccess/platform-desktop__state-cancelled.dark.png` |
| platform=desktop, state=failed | light | `DeskLarkAccess/platform-desktop__state-failed.light.png` |
| platform=desktop, state=failed | dark | `DeskLarkAccess/platform-desktop__state-failed.dark.png` |
| platform=desktop, state=offline | light | `DeskLarkAccess/platform-desktop__state-offline.light.png` |
| platform=desktop, state=offline | dark | `DeskLarkAccess/platform-desktop__state-offline.dark.png` |
| platform=desktop, state=restored | light | `DeskLarkAccess/platform-desktop__state-restored.light.png` |
| platform=desktop, state=restored | dark | `DeskLarkAccess/platform-desktop__state-restored.dark.png` |
| platform=desktop, state=invitation | light | `DeskLarkAccess/platform-desktop__state-invitation.light.png` |
| platform=desktop, state=invitation | dark | `DeskLarkAccess/platform-desktop__state-invitation.dark.png` |
| platform=desktop, state=link | light | `DeskLarkAccess/platform-desktop__state-link.light.png` |
| platform=desktop, state=link | dark | `DeskLarkAccess/platform-desktop__state-link.dark.png` |
| platform=desktop, state=guest | light | `DeskLarkAccess/platform-desktop__state-guest.light.png` |
| platform=desktop, state=guest | dark | `DeskLarkAccess/platform-desktop__state-guest.dark.png` |
| platform=desktop, state=ask | light | `DeskLarkAccess/platform-desktop__state-ask.light.png` |
| platform=desktop, state=ask | dark | `DeskLarkAccess/platform-desktop__state-ask.dark.png` |
| platform=desktop, state=verified | light | `DeskLarkAccess/platform-desktop__state-verified.light.png` |
| platform=desktop, state=verified | dark | `DeskLarkAccess/platform-desktop__state-verified.dark.png` |
| platform=desktop, state=requesting | light | `DeskLarkAccess/platform-desktop__state-requesting.light.png` |
| platform=desktop, state=requesting | dark | `DeskLarkAccess/platform-desktop__state-requesting.dark.png` |
| platform=desktop, state=requested | light | `DeskLarkAccess/platform-desktop__state-requested.light.png` |
| platform=desktop, state=requested | dark | `DeskLarkAccess/platform-desktop__state-requested.dark.png` |
| platform=desktop, state=requestFailed | light | `DeskLarkAccess/platform-desktop__state-requestFailed.light.png` |
| platform=desktop, state=requestFailed | dark | `DeskLarkAccess/platform-desktop__state-requestFailed.dark.png` |
| platform=desktop, state=automatic | light | `DeskLarkAccess/platform-desktop__state-automatic.light.png` |
| platform=desktop, state=automatic | dark | `DeskLarkAccess/platform-desktop__state-automatic.dark.png` |
| platform=desktop, state=joining | light | `DeskLarkAccess/platform-desktop__state-joining.light.png` |
| platform=desktop, state=joining | dark | `DeskLarkAccess/platform-desktop__state-joining.dark.png` |
| platform=desktop, state=joined | light | `DeskLarkAccess/platform-desktop__state-joined.light.png` |
| platform=desktop, state=joined | dark | `DeskLarkAccess/platform-desktop__state-joined.dark.png` |
| platform=desktop, state=expired | light | `DeskLarkAccess/platform-desktop__state-expired.light.png` |
| platform=desktop, state=expired | dark | `DeskLarkAccess/platform-desktop__state-expired.dark.png` |
| platform=desktop, state=wrongCompany | light | `DeskLarkAccess/platform-desktop__state-wrongCompany.light.png` |
| platform=desktop, state=wrongCompany | dark | `DeskLarkAccess/platform-desktop__state-wrongCompany.dark.png` |
| platform=desktop, state=removalNotice | light | `DeskLarkAccess/platform-desktop__state-removalNotice.light.png` |
| platform=desktop, state=removalNotice | dark | `DeskLarkAccess/platform-desktop__state-removalNotice.dark.png` |
| platform=desktop, state=removed | light | `DeskLarkAccess/platform-desktop__state-removed.light.png` |
| platform=desktop, state=removed | dark | `DeskLarkAccess/platform-desktop__state-removed.dark.png` |
| platform=web, state=reminder | light | `DeskLarkAccess/platform-web__state-reminder.light.png` |
| platform=web, state=reminder | dark | `DeskLarkAccess/platform-web__state-reminder.dark.png` |
| platform=web, state=deadline | light | `DeskLarkAccess/platform-web__state-deadline.light.png` |
| platform=web, state=deadline | dark | `DeskLarkAccess/platform-web__state-deadline.dark.png` |
| platform=web, state=paused | light | `DeskLarkAccess/platform-web__state-paused.light.png` |
| platform=web, state=paused | dark | `DeskLarkAccess/platform-web__state-paused.dark.png` |
| platform=web, state=checking | light | `DeskLarkAccess/platform-web__state-checking.light.png` |
| platform=web, state=checking | dark | `DeskLarkAccess/platform-web__state-checking.dark.png` |
| platform=web, state=slow | light | `DeskLarkAccess/platform-web__state-slow.light.png` |
| platform=web, state=slow | dark | `DeskLarkAccess/platform-web__state-slow.dark.png` |
| platform=web, state=cancelled | light | `DeskLarkAccess/platform-web__state-cancelled.light.png` |
| platform=web, state=cancelled | dark | `DeskLarkAccess/platform-web__state-cancelled.dark.png` |
| platform=web, state=failed | light | `DeskLarkAccess/platform-web__state-failed.light.png` |
| platform=web, state=failed | dark | `DeskLarkAccess/platform-web__state-failed.dark.png` |
| platform=web, state=offline | light | `DeskLarkAccess/platform-web__state-offline.light.png` |
| platform=web, state=offline | dark | `DeskLarkAccess/platform-web__state-offline.dark.png` |
| platform=web, state=restored | light | `DeskLarkAccess/platform-web__state-restored.light.png` |
| platform=web, state=restored | dark | `DeskLarkAccess/platform-web__state-restored.dark.png` |
| platform=web, state=invitation | light | `DeskLarkAccess/platform-web__state-invitation.light.png` |
| platform=web, state=invitation | dark | `DeskLarkAccess/platform-web__state-invitation.dark.png` |
| platform=web, state=link | light | `DeskLarkAccess/platform-web__state-link.light.png` |
| platform=web, state=link | dark | `DeskLarkAccess/platform-web__state-link.dark.png` |
| platform=web, state=guest | light | `DeskLarkAccess/platform-web__state-guest.light.png` |
| platform=web, state=guest | dark | `DeskLarkAccess/platform-web__state-guest.dark.png` |
| platform=web, state=ask | light | `DeskLarkAccess/platform-web__state-ask.light.png` |
| platform=web, state=ask | dark | `DeskLarkAccess/platform-web__state-ask.dark.png` |
| platform=web, state=verified | light | `DeskLarkAccess/platform-web__state-verified.light.png` |
| platform=web, state=verified | dark | `DeskLarkAccess/platform-web__state-verified.dark.png` |
| platform=web, state=requesting | light | `DeskLarkAccess/platform-web__state-requesting.light.png` |
| platform=web, state=requesting | dark | `DeskLarkAccess/platform-web__state-requesting.dark.png` |
| platform=web, state=requested | light | `DeskLarkAccess/platform-web__state-requested.light.png` |
| platform=web, state=requested | dark | `DeskLarkAccess/platform-web__state-requested.dark.png` |
| platform=web, state=requestFailed | light | `DeskLarkAccess/platform-web__state-requestFailed.light.png` |
| platform=web, state=requestFailed | dark | `DeskLarkAccess/platform-web__state-requestFailed.dark.png` |
| platform=web, state=automatic | light | `DeskLarkAccess/platform-web__state-automatic.light.png` |
| platform=web, state=automatic | dark | `DeskLarkAccess/platform-web__state-automatic.dark.png` |
| platform=web, state=joining | light | `DeskLarkAccess/platform-web__state-joining.light.png` |
| platform=web, state=joining | dark | `DeskLarkAccess/platform-web__state-joining.dark.png` |
| platform=web, state=joined | light | `DeskLarkAccess/platform-web__state-joined.light.png` |
| platform=web, state=joined | dark | `DeskLarkAccess/platform-web__state-joined.dark.png` |
| platform=web, state=expired | light | `DeskLarkAccess/platform-web__state-expired.light.png` |
| platform=web, state=expired | dark | `DeskLarkAccess/platform-web__state-expired.dark.png` |
| platform=web, state=wrongCompany | light | `DeskLarkAccess/platform-web__state-wrongCompany.light.png` |
| platform=web, state=wrongCompany | dark | `DeskLarkAccess/platform-web__state-wrongCompany.dark.png` |
| platform=web, state=removalNotice | light | `DeskLarkAccess/platform-web__state-removalNotice.light.png` |
| platform=web, state=removalNotice | dark | `DeskLarkAccess/platform-web__state-removalNotice.dark.png` |
| platform=web, state=removed | light | `DeskLarkAccess/platform-web__state-removed.light.png` |
| platform=web, state=removed | dark | `DeskLarkAccess/platform-web__state-removed.dark.png` |

## Shared components

- **PhoneTerminals** (theme={{theme}}, platform={{platform}}, state=open)
- **DeskShell** (theme={{theme}}, platform={{platform}}, workspaces=shared, workspaces-active=true)
- **DeskTaskList** (theme={{theme}}, platform={{platform}}, state=all)

## Token

`--danger`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--font-sans`, `--line`, `--line-focus`, `--radius-card`, `--radius-panel`, `--surface-canvas`, `--surface-card`, `--surface-ground`, `--surface-modal`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{mobile}}`
  - component **PhoneTerminals**
- if `{{shell}}`
  - component **DeskShell**
- if `{{workbench}}`
  - component **DeskTaskList**
- if `{{notice}}`
  - aside role=“status”
    - “{{title}}”
    - p “{{body}}”
    - button type=“button” “{{action}}”
- if `{{page}}`
  - main
    - section role=“{{role}}” aria-label=“{{title}}” aria-modal=“{{mobile}}”
      - if `{{desktop}}`
        - header “{{place}}”
      - if `{{mobile}}`
        - header
          - h1 “{{title}}”
          - button aria-label=“Close” type=“button”
            - svg
      - if `{{desktop}}`
        - h1 “{{title}}”
      - p “{{body}}”
      - if `{{detail}}`
        - p “{{detail}}”
      - if `{{problem}}`
        - p role=“alert” “{{problem}}”
      - button type=“button” “{{action}}”
      - if `{{second}}`
        - button type=“button” “{{second}}”

## Copy

### Template

- “Close”

### Script (default data and state-switched copy)

- “Continue with Lark”
- “Your access to Payments is paused”
- “You missed the Dec 30, 9:41 AM deadline. Verify with Acme in Lark to get back in.”
- “Your Tasks and history stay. Your agents keep working but cannot write to Payments.”
- “Go to Workspaces”
- “Join Payments?”
- “Leen invited you as a Member. Verify with Acme in Lark to join.”
- “You will see its Tasks, Projects and Documents.”
- “Decline”
- “Ask to join Payments?”
- “Lark verified you at Acme. Send an Access request to Leen to join as a Member.”
- “Send Access request”
- “Cancel”
- “Verify with Lark by Dec 30, 9:41 AM”
- “Payments will pause your access if you miss the deadline.”
- “Verify with Lark today by 9:41 AM”
- “Checking with Lark…”
- “Lark is taking longer than usual. Finish signing in in your browser or try again.”
- “Try again”
- “You cancelled verification. Continue with Lark to try again.”
- “Lark could not verify you. Try again or ask Leen to check the app.”
- “You are offline. Reconnect and continue with Lark.”
- “You can open Payments again”
- “Your Tasks, Projects and follows are still here.”
- “Open Payments”
- “This link lets you join as a Member. Verify with Acme in Lark first.”
- “Leen invited you as a Guest. You can read, comment and review.”
- “Join Payments”
- “Verify with Acme in Lark to ask Leen for access.”
- “Sending…”
- “You asked to join Payments”
- “Leen will see your Access request. Payments opens when Leen approves it.”
- “Take it back”
- “Your request was not sent. Check your connection and try again.”
- “Acme members join automatically. Continue with Lark to verify and join as a Member.”
- “Lark verified you at Acme. Opening Payments…”
- “Joining…”
- “You joined Payments”
- “You can now see its Tasks, Projects and Documents.”
- “This invitation expired”
- “Ask Leen for a new invitation to Payments.”
- “Payments is for Acme members”
- “Use your Acme account in Lark to join as a Member.”
- “Use another account”
- “Lark sign-in ends on Dec 30, 9:41 AM”
- “Add another way to sign in before Leen removes the Lark app from Payments.”
- “Sign-in methods”
- “Leen removed the Lark app”
- “You can sign in another way and keep using Payments.”
- “Sigo”
- “Payments”
