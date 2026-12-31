<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Sign-in methods (DeskSignInMethods)

- Source: [DeskSignInMethods.dc.html](../DeskSignInMethods.dc.html)
- Source hash: `sha256:d1d9fbd05fc1c7b8`
- Page title: Desktop · Sign-in methods
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | list / suggest / last / add / browser / added / remove / impact / removed / conflict / failed / offline / changed / refused | "list" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=list / suggest / last / add / browser / added / remove / impact / removed / conflict / failed / offline / changed | desktop | partial | 1 |
| platform=desktop, state=refused | desktop | not-started | 0 |
| platform=web, state=list / suggest / last / add / browser / added / remove / impact / removed / conflict / failed / offline / changed | web | partial | 2 |
| platform=web, state=refused | web | partial | 1 |

State screenshots (run `pnpm design:render DeskSignInMethods` into `docs/design/export/DeskSignInMethods/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=list | dark | `DeskSignInMethods/platform-desktop__state-list.dark.png` |
| platform=desktop, state=list | light | `DeskSignInMethods/platform-desktop__state-list.light.png` |
| platform=desktop, state=suggest | dark | `DeskSignInMethods/platform-desktop__state-suggest.dark.png` |
| platform=desktop, state=suggest | light | `DeskSignInMethods/platform-desktop__state-suggest.light.png` |
| platform=desktop, state=last | dark | `DeskSignInMethods/platform-desktop__state-last.dark.png` |
| platform=desktop, state=last | light | `DeskSignInMethods/platform-desktop__state-last.light.png` |
| platform=desktop, state=add | dark | `DeskSignInMethods/platform-desktop__state-add.dark.png` |
| platform=desktop, state=add | light | `DeskSignInMethods/platform-desktop__state-add.light.png` |
| platform=desktop, state=browser | dark | `DeskSignInMethods/platform-desktop__state-browser.dark.png` |
| platform=desktop, state=browser | light | `DeskSignInMethods/platform-desktop__state-browser.light.png` |
| platform=desktop, state=added | dark | `DeskSignInMethods/platform-desktop__state-added.dark.png` |
| platform=desktop, state=added | light | `DeskSignInMethods/platform-desktop__state-added.light.png` |
| platform=desktop, state=remove | dark | `DeskSignInMethods/platform-desktop__state-remove.dark.png` |
| platform=desktop, state=remove | light | `DeskSignInMethods/platform-desktop__state-remove.light.png` |
| platform=desktop, state=impact | dark | `DeskSignInMethods/platform-desktop__state-impact.dark.png` |
| platform=desktop, state=impact | light | `DeskSignInMethods/platform-desktop__state-impact.light.png` |
| platform=desktop, state=removed | dark | `DeskSignInMethods/platform-desktop__state-removed.dark.png` |
| platform=desktop, state=removed | light | `DeskSignInMethods/platform-desktop__state-removed.light.png` |
| platform=desktop, state=conflict | dark | `DeskSignInMethods/platform-desktop__state-conflict.dark.png` |
| platform=desktop, state=conflict | light | `DeskSignInMethods/platform-desktop__state-conflict.light.png` |
| platform=desktop, state=failed | dark | `DeskSignInMethods/platform-desktop__state-failed.dark.png` |
| platform=desktop, state=failed | light | `DeskSignInMethods/platform-desktop__state-failed.light.png` |
| platform=desktop, state=offline | dark | `DeskSignInMethods/platform-desktop__state-offline.dark.png` |
| platform=desktop, state=offline | light | `DeskSignInMethods/platform-desktop__state-offline.light.png` |
| platform=desktop, state=changed | dark | `DeskSignInMethods/platform-desktop__state-changed.dark.png` |
| platform=desktop, state=changed | light | `DeskSignInMethods/platform-desktop__state-changed.light.png` |
| platform=desktop, state=refused | dark | `DeskSignInMethods/platform-desktop__state-refused.dark.png` |
| platform=desktop, state=refused | light | `DeskSignInMethods/platform-desktop__state-refused.light.png` |
| platform=web, state=list | dark | `DeskSignInMethods/platform-web__state-list.dark.png` |
| platform=web, state=list | light | `DeskSignInMethods/platform-web__state-list.light.png` |
| platform=web, state=suggest | dark | `DeskSignInMethods/platform-web__state-suggest.dark.png` |
| platform=web, state=suggest | light | `DeskSignInMethods/platform-web__state-suggest.light.png` |
| platform=web, state=last | dark | `DeskSignInMethods/platform-web__state-last.dark.png` |
| platform=web, state=last | light | `DeskSignInMethods/platform-web__state-last.light.png` |
| platform=web, state=add | dark | `DeskSignInMethods/platform-web__state-add.dark.png` |
| platform=web, state=add | light | `DeskSignInMethods/platform-web__state-add.light.png` |
| platform=web, state=browser | dark | `DeskSignInMethods/platform-web__state-browser.dark.png` |
| platform=web, state=browser | light | `DeskSignInMethods/platform-web__state-browser.light.png` |
| platform=web, state=added | dark | `DeskSignInMethods/platform-web__state-added.dark.png` |
| platform=web, state=added | light | `DeskSignInMethods/platform-web__state-added.light.png` |
| platform=web, state=remove | dark | `DeskSignInMethods/platform-web__state-remove.dark.png` |
| platform=web, state=remove | light | `DeskSignInMethods/platform-web__state-remove.light.png` |
| platform=web, state=impact | dark | `DeskSignInMethods/platform-web__state-impact.dark.png` |
| platform=web, state=impact | light | `DeskSignInMethods/platform-web__state-impact.light.png` |
| platform=web, state=removed | dark | `DeskSignInMethods/platform-web__state-removed.dark.png` |
| platform=web, state=removed | light | `DeskSignInMethods/platform-web__state-removed.light.png` |
| platform=web, state=conflict | dark | `DeskSignInMethods/platform-web__state-conflict.dark.png` |
| platform=web, state=conflict | light | `DeskSignInMethods/platform-web__state-conflict.light.png` |
| platform=web, state=failed | dark | `DeskSignInMethods/platform-web__state-failed.dark.png` |
| platform=web, state=failed | light | `DeskSignInMethods/platform-web__state-failed.light.png` |
| platform=web, state=offline | dark | `DeskSignInMethods/platform-web__state-offline.dark.png` |
| platform=web, state=offline | light | `DeskSignInMethods/platform-web__state-offline.light.png` |
| platform=web, state=changed | dark | `DeskSignInMethods/platform-web__state-changed.dark.png` |
| platform=web, state=changed | light | `DeskSignInMethods/platform-web__state-changed.light.png` |
| platform=web, state=refused | dark | `DeskSignInMethods/platform-web__state-refused.dark.png` |
| platform=web, state=refused | light | `DeskSignInMethods/platform-web__state-refused.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=true)
- **DeskSettingsNav** (theme={{theme}}, page=account, platform={{platform}}, signed-in=true)

## Token

`--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--surface-canvas`, `--surface-float`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“Settings” aria-modal=“{{modal}}”
  - aside
    - if `{{isDesktop}}`
      - div role=“group” aria-label=“Window controls”
        - button aria-label=“Close Settings” type=“button”
        - button aria-label=“Minimize” type=“button”
        - button aria-label=“Zoom” type=“button”
    - if `{{isWeb}}` “Settings”
    - component **DeskSettingsNav**
  - header
    - button aria-label=“Back to Account” type=“button”
      - svg
    - h1 “Sign-in methods”
    - if `{{isWeb}}`
      - button aria-label=“Close Settings” type=“button”
        - svg
  - if `{{suggest}}`
    - “Add another way to sign in”
    - “Keep access to your account if you leave Acme or lose your Lark account.”
    - button type=“button” “Add method…”
  - section aria-label=“Your sign-in methods”
    - if `{{lark}}`
      - “Lark”
      - “Acme”
      - button type=“button” “Remove…”
    - if `{{github}}`
      - “GitHub”
      - “zio-314”
      - button type=“button” “Remove…”
    - if `{{only}}`
      - p “Add another method before you remove this one.”
  - if `{{offer}}`
    - button type=“button” “Add method…”
  - if `{{notice}}`
    - p role=“status” “{{notice}}”
  - if `{{error}}`
    - p role=“alert” “{{error}}”
  - if `{{dialog}}`
    - section role=“dialog” aria-modal=“true”
      - h2 “{{title}}”
      - p “{{body}}”
      - if `{{add}}`
        - each `{{choices}}` as `choice`
          - button type=“button” “Continue with {{choice}}”
      - if `{{impact}}`
        - ul aria-label=“Workspaces where access will pause”
          - each `{{workspaces}}` as `name`
            - li “{{name}}”
      - button type=“button” “{{cancel}}”
      - if `{{action}}`
        - button type=“button” “{{action}}”

## Copy

### Template

- “Settings”
- “Window controls”
- “Close Settings”
- “Minimize”
- “Zoom”
- “Back to Account”
- “Sign-in methods”
- “Add another way to sign in”
- “Keep access to your account if you leave Acme or lose your Lark account.”
- “Add method…”
- “Your sign-in methods”
- “Lark”
- “Acme”
- “Remove…”
- “GitHub”
- “zio-314”
- “Add another method before you remove this one.”
- “Continue with {{choice}}”
- “Workspaces where access will pause”

### Script (default data and state-switched copy)

- “Add a sign-in method”
- “Sign in with the account you want to add.”
- “Finish in your browser”
- “Sign in with Lark, then return here.”
- “Open browser again”
- “Remove GitHub?”
- “You can still sign in with Lark. Your Bots and computers stay with you.”
- “Remove GitHub”
- “Remove Lark?”
- “You can still sign in with GitHub. Your access to these Workspaces pauses until you verify again.”
- “Remove Lark”
- “Lark is already linked”
- “This Lark account belongs to acme-zio. Switch to that account to use it.”
- “Switch account”
- “Add Google to your account?”
- “Next time you can sign in with GitHub or Google.”
- “Add Google”
- “Not now”
- “Cancel”
- “Google”
- “Lark”
- “Payments”
- “Design Crit”
- “Lark added.”
- “Lark removed.”
- “Your methods changed on another device. Review the list before removing a method.”
- “Google did not finish signing you in. Add the method again.”
- “You are offline. Reconnect and try again.”
