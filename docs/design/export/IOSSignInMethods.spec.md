<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Sign-in methods (IOSSignInMethods)

- Source: [IOSSignInMethods.dc.html](../IOSSignInMethods.dc.html)
- Source hash: `sha256:027846f11320288e`
- Page title: iOS · Sign-in methods
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | list / suggest / last / add / browser / added / remove / impact / removed / conflict / failed / offline / changed | "list" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=list / suggest / last / add / browser / added / remove / impact / removed / conflict / failed / offline / changed | ios | not-started | 0 |
| platform=android, state=list / suggest / last / add / browser / added / remove / impact / removed / conflict / failed / offline / changed | android | not-started | 0 |

State screenshots (run `pnpm design:render IOSSignInMethods` into `docs/design/export/IOSSignInMethods/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=list | dark | `IOSSignInMethods/platform-ios__state-list.dark.png` |
| platform=ios, state=list | light | `IOSSignInMethods/platform-ios__state-list.light.png` |
| platform=ios, state=suggest | dark | `IOSSignInMethods/platform-ios__state-suggest.dark.png` |
| platform=ios, state=suggest | light | `IOSSignInMethods/platform-ios__state-suggest.light.png` |
| platform=ios, state=last | dark | `IOSSignInMethods/platform-ios__state-last.dark.png` |
| platform=ios, state=last | light | `IOSSignInMethods/platform-ios__state-last.light.png` |
| platform=ios, state=add | dark | `IOSSignInMethods/platform-ios__state-add.dark.png` |
| platform=ios, state=add | light | `IOSSignInMethods/platform-ios__state-add.light.png` |
| platform=ios, state=browser | dark | `IOSSignInMethods/platform-ios__state-browser.dark.png` |
| platform=ios, state=browser | light | `IOSSignInMethods/platform-ios__state-browser.light.png` |
| platform=ios, state=added | dark | `IOSSignInMethods/platform-ios__state-added.dark.png` |
| platform=ios, state=added | light | `IOSSignInMethods/platform-ios__state-added.light.png` |
| platform=ios, state=remove | dark | `IOSSignInMethods/platform-ios__state-remove.dark.png` |
| platform=ios, state=remove | light | `IOSSignInMethods/platform-ios__state-remove.light.png` |
| platform=ios, state=impact | dark | `IOSSignInMethods/platform-ios__state-impact.dark.png` |
| platform=ios, state=impact | light | `IOSSignInMethods/platform-ios__state-impact.light.png` |
| platform=ios, state=removed | dark | `IOSSignInMethods/platform-ios__state-removed.dark.png` |
| platform=ios, state=removed | light | `IOSSignInMethods/platform-ios__state-removed.light.png` |
| platform=ios, state=conflict | dark | `IOSSignInMethods/platform-ios__state-conflict.dark.png` |
| platform=ios, state=conflict | light | `IOSSignInMethods/platform-ios__state-conflict.light.png` |
| platform=ios, state=failed | dark | `IOSSignInMethods/platform-ios__state-failed.dark.png` |
| platform=ios, state=failed | light | `IOSSignInMethods/platform-ios__state-failed.light.png` |
| platform=ios, state=offline | dark | `IOSSignInMethods/platform-ios__state-offline.dark.png` |
| platform=ios, state=offline | light | `IOSSignInMethods/platform-ios__state-offline.light.png` |
| platform=ios, state=changed | dark | `IOSSignInMethods/platform-ios__state-changed.dark.png` |
| platform=ios, state=changed | light | `IOSSignInMethods/platform-ios__state-changed.light.png` |
| platform=android, state=list | dark | `IOSSignInMethods/platform-android__state-list.dark.png` |
| platform=android, state=list | light | `IOSSignInMethods/platform-android__state-list.light.png` |
| platform=android, state=suggest | dark | `IOSSignInMethods/platform-android__state-suggest.dark.png` |
| platform=android, state=suggest | light | `IOSSignInMethods/platform-android__state-suggest.light.png` |
| platform=android, state=last | dark | `IOSSignInMethods/platform-android__state-last.dark.png` |
| platform=android, state=last | light | `IOSSignInMethods/platform-android__state-last.light.png` |
| platform=android, state=add | dark | `IOSSignInMethods/platform-android__state-add.dark.png` |
| platform=android, state=add | light | `IOSSignInMethods/platform-android__state-add.light.png` |
| platform=android, state=browser | dark | `IOSSignInMethods/platform-android__state-browser.dark.png` |
| platform=android, state=browser | light | `IOSSignInMethods/platform-android__state-browser.light.png` |
| platform=android, state=added | dark | `IOSSignInMethods/platform-android__state-added.dark.png` |
| platform=android, state=added | light | `IOSSignInMethods/platform-android__state-added.light.png` |
| platform=android, state=remove | dark | `IOSSignInMethods/platform-android__state-remove.dark.png` |
| platform=android, state=remove | light | `IOSSignInMethods/platform-android__state-remove.light.png` |
| platform=android, state=impact | dark | `IOSSignInMethods/platform-android__state-impact.dark.png` |
| platform=android, state=impact | light | `IOSSignInMethods/platform-android__state-impact.light.png` |
| platform=android, state=removed | dark | `IOSSignInMethods/platform-android__state-removed.dark.png` |
| platform=android, state=removed | light | `IOSSignInMethods/platform-android__state-removed.light.png` |
| platform=android, state=conflict | dark | `IOSSignInMethods/platform-android__state-conflict.dark.png` |
| platform=android, state=conflict | light | `IOSSignInMethods/platform-android__state-conflict.light.png` |
| platform=android, state=failed | dark | `IOSSignInMethods/platform-android__state-failed.dark.png` |
| platform=android, state=failed | light | `IOSSignInMethods/platform-android__state-failed.light.png` |
| platform=android, state=offline | dark | `IOSSignInMethods/platform-android__state-offline.dark.png` |
| platform=android, state=offline | light | `IOSSignInMethods/platform-android__state-offline.light.png` |
| platform=android, state=changed | dark | `IOSSignInMethods/platform-android__state-changed.dark.png` |
| platform=android, state=changed | light | `IOSSignInMethods/platform-android__state-changed.light.png` |

## Shared components

- **IOSSettings** (theme={{theme}}, platform=ios, state=account)

## Token

`--danger`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-on-primary`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--line`, `--surface-canvas`, `--surface-card`, `--surface-grouped`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“Settings”
  - if `{{ios}}`
    - component **IOSSettings**
  - main
    - if `{{ios}}`
    - header
      - button aria-label=“Back to Account” type=“button”
        - svg
      - h2 “Sign-in methods”
      - if `{{ios}}`
        - button aria-label=“Close” type=“button”
          - svg
    - each `{{methods}}` as `method`
      - “{{method.provider}}”
      - “{{method.name}}”
      - button aria-label=“Remove {{method.provider}}” type=“button” “Remove…”
    - if `{{hint}}`
      - p “{{hint}}”
    - button type=“button” “Add method…”
    - if `{{notice}}`
      - p role=“status” “{{notice}}”
    - if `{{error}}`
      - p role=“alert” “{{error}}”
  - if `{{dialog}}`
    - section role=“dialog” aria-modal=“true”
      - h2 “{{title}}”
      - p “{{body}}”
      - if `{{impact}}`
        - ul
          - li “Payments”
          - li “Design Crit”
      - if `{{add}}`
        - button type=“button” “Continue with Apple”
        - button type=“button” “Continue with Google”
        - button type=“button” “Continue with Lark”
      - if `{{action}}`
        - button type=“button” “{{action}}”
      - button type=“button” “Cancel”

## Copy

### Template

- “Settings”
- “Back to Account”
- “Sign-in methods”
- “Close”
- “Remove {{method.provider}}”
- “Remove…”
- “Add method…”
- “Payments”
- “Design Crit”
- “Continue with Apple”
- “Continue with Google”
- “Continue with Lark”
- “Cancel”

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
- “Lark”
- “Acme”
- “GitHub”
- “Keep access to your account if you leave Acme or lose your Lark account.”
- “Add another method before you remove this one.”
- “Lark added.”
- “Lark removed.”
- “Your methods changed on another device. Review the list before removing a method.”
- “Google did not finish signing you in. Add the method again.”
- “You are offline. Reconnect and try again.”
