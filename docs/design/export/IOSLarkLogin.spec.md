<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Sign in with Lark (IOSLarkLogin)

- Source: [IOSLarkLogin.dc.html](../IOSLarkLogin.dc.html)
- Source hash: `sha256:9685a608c27f3994`
- Page title: iOS · Sign in with Lark
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | welcome / link / cancelled / address / remembered / unknown / unavailable / checking / offline / browser / failed / mismatch / suggest | "welcome" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=welcome / link / cancelled / address / remembered / unknown / unavailable / checking / offline / browser / failed / mismatch / suggest | ios | partial | 1 |
| platform=android, state=welcome / link / cancelled / address / remembered / unknown / unavailable / checking / offline / browser / failed / mismatch / suggest | android | partial | 1 |

State screenshots (run `pnpm design:render IOSLarkLogin` into `docs/design/export/IOSLarkLogin/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=welcome | dark | `IOSLarkLogin/platform-ios__state-welcome.dark.png` |
| platform=ios, state=welcome | light | `IOSLarkLogin/platform-ios__state-welcome.light.png` |
| platform=ios, state=link | dark | `IOSLarkLogin/platform-ios__state-link.dark.png` |
| platform=ios, state=link | light | `IOSLarkLogin/platform-ios__state-link.light.png` |
| platform=ios, state=cancelled | dark | `IOSLarkLogin/platform-ios__state-cancelled.dark.png` |
| platform=ios, state=cancelled | light | `IOSLarkLogin/platform-ios__state-cancelled.light.png` |
| platform=ios, state=address | dark | `IOSLarkLogin/platform-ios__state-address.dark.png` |
| platform=ios, state=address | light | `IOSLarkLogin/platform-ios__state-address.light.png` |
| platform=ios, state=remembered | dark | `IOSLarkLogin/platform-ios__state-remembered.dark.png` |
| platform=ios, state=remembered | light | `IOSLarkLogin/platform-ios__state-remembered.light.png` |
| platform=ios, state=unknown | dark | `IOSLarkLogin/platform-ios__state-unknown.dark.png` |
| platform=ios, state=unknown | light | `IOSLarkLogin/platform-ios__state-unknown.light.png` |
| platform=ios, state=unavailable | dark | `IOSLarkLogin/platform-ios__state-unavailable.dark.png` |
| platform=ios, state=unavailable | light | `IOSLarkLogin/platform-ios__state-unavailable.light.png` |
| platform=ios, state=checking | dark | `IOSLarkLogin/platform-ios__state-checking.dark.png` |
| platform=ios, state=checking | light | `IOSLarkLogin/platform-ios__state-checking.light.png` |
| platform=ios, state=offline | dark | `IOSLarkLogin/platform-ios__state-offline.dark.png` |
| platform=ios, state=offline | light | `IOSLarkLogin/platform-ios__state-offline.light.png` |
| platform=ios, state=browser | dark | `IOSLarkLogin/platform-ios__state-browser.dark.png` |
| platform=ios, state=browser | light | `IOSLarkLogin/platform-ios__state-browser.light.png` |
| platform=ios, state=failed | dark | `IOSLarkLogin/platform-ios__state-failed.dark.png` |
| platform=ios, state=failed | light | `IOSLarkLogin/platform-ios__state-failed.light.png` |
| platform=ios, state=mismatch | dark | `IOSLarkLogin/platform-ios__state-mismatch.dark.png` |
| platform=ios, state=mismatch | light | `IOSLarkLogin/platform-ios__state-mismatch.light.png` |
| platform=ios, state=suggest | dark | `IOSLarkLogin/platform-ios__state-suggest.dark.png` |
| platform=ios, state=suggest | light | `IOSLarkLogin/platform-ios__state-suggest.light.png` |
| platform=android, state=welcome | dark | `IOSLarkLogin/platform-android__state-welcome.dark.png` |
| platform=android, state=welcome | light | `IOSLarkLogin/platform-android__state-welcome.light.png` |
| platform=android, state=link | dark | `IOSLarkLogin/platform-android__state-link.dark.png` |
| platform=android, state=link | light | `IOSLarkLogin/platform-android__state-link.light.png` |
| platform=android, state=cancelled | dark | `IOSLarkLogin/platform-android__state-cancelled.dark.png` |
| platform=android, state=cancelled | light | `IOSLarkLogin/platform-android__state-cancelled.light.png` |
| platform=android, state=address | dark | `IOSLarkLogin/platform-android__state-address.dark.png` |
| platform=android, state=address | light | `IOSLarkLogin/platform-android__state-address.light.png` |
| platform=android, state=remembered | dark | `IOSLarkLogin/platform-android__state-remembered.dark.png` |
| platform=android, state=remembered | light | `IOSLarkLogin/platform-android__state-remembered.light.png` |
| platform=android, state=unknown | dark | `IOSLarkLogin/platform-android__state-unknown.dark.png` |
| platform=android, state=unknown | light | `IOSLarkLogin/platform-android__state-unknown.light.png` |
| platform=android, state=unavailable | dark | `IOSLarkLogin/platform-android__state-unavailable.dark.png` |
| platform=android, state=unavailable | light | `IOSLarkLogin/platform-android__state-unavailable.light.png` |
| platform=android, state=checking | dark | `IOSLarkLogin/platform-android__state-checking.dark.png` |
| platform=android, state=checking | light | `IOSLarkLogin/platform-android__state-checking.light.png` |
| platform=android, state=offline | dark | `IOSLarkLogin/platform-android__state-offline.dark.png` |
| platform=android, state=offline | light | `IOSLarkLogin/platform-android__state-offline.light.png` |
| platform=android, state=browser | dark | `IOSLarkLogin/platform-android__state-browser.dark.png` |
| platform=android, state=browser | light | `IOSLarkLogin/platform-android__state-browser.light.png` |
| platform=android, state=failed | dark | `IOSLarkLogin/platform-android__state-failed.dark.png` |
| platform=android, state=failed | light | `IOSLarkLogin/platform-android__state-failed.light.png` |
| platform=android, state=mismatch | dark | `IOSLarkLogin/platform-android__state-mismatch.dark.png` |
| platform=android, state=mismatch | light | `IOSLarkLogin/platform-android__state-mismatch.light.png` |
| platform=android, state=suggest | dark | `IOSLarkLogin/platform-android__state-suggest.dark.png` |
| platform=android, state=suggest | light | `IOSLarkLogin/platform-android__state-suggest.light.png` |

## Shared components

- **EmptyArt** (theme={{theme}}, shape=mark)
- **PhoneTerminals** (theme={{theme}}, platform={{platform}}, state=open)

## Token

`--danger`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-on-primary`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--line-focus`, `--surface-canvas`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“Sign in”
  - if `{{signIn}}`
    - component **EmptyArt**
    - h1 “Your agents work while you are out”
    - p “They work on your computers and ask you here when they need a decision.”
    - button type=“button” “Continue with Apple”
    - button type=“button” “GitHub”
    - button type=“button” “Google”
    - button type=“button” “Continue with Lark”
    - button type=“button” “Scan code on computer”
    - button type=“button” “Use self-hosted server”
  - if `{{join}}`
    - component **PhoneTerminals**
  - if `{{sheet}}`
    - section role=“dialog” aria-modal=“true”
      - header
        - h1 “{{title}}”
        - button aria-label=“Close” type=“button”
          - svg
      - p “{{body}}”
      - if `{{address}}`
        - label “Workspace URL”
        - input placeholder=“sigo.sh/acme”
      - if `{{problem}}`
        - p role=“alert” “{{problem}}”
      - button type=“button” “{{primary}}”
      - if `{{other}}`
        - button type=“button” “{{other}}”

## Copy

### Template

- “Sign in”
- “Your agents work while you are out”
- “They work on your computers and ask you here when they need a decision.”
- “Continue with Apple”
- “GitHub”
- “Google”
- “Continue with Lark”
- “Scan code on computer”
- “Use self-hosted server”
- “Close”
- “Workspace URL”
- “sigo.sh/acme”

### Script (default data and state-switched copy)

- “You cancelled sign-in. Try again or choose another way.”
- “Check the Workspace URL in Workspace settings > General or ask the Owner for the sign-in link.”
- “Check your connection and try again.”
- “Lark could not sign you in. Ask the Owner to check the app, then try again.”
- “Payments is for Acme”
- “Use your Acme account in Lark to join this Workspace.”
- “Use another account”
- “Finish in your browser”
- “Sign in with Lark, then come back here.”
- “Open browser again”
- “Cancel”
- “Add another way to sign in”
- “Keep access to your account if you leave Acme or lose your Lark account.”
- “Add method”
- “Later”
- “Join Payments?”
- “Sign in with Lark”
- “Leen invited you to join as a Member. Sign in to continue.”
- “You last signed in to Payments. Continue or enter another Workspace URL.”
- “Enter the Workspace URL from Workspace settings > General or paste the sign-in link.”
- “Checking…”
- “Continue with Lark”
- “Other ways to sign in”
- “Back”
