<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · Sign in with Lark (WebLarkLogin)

- Source: [WebLarkLogin.dc.html](../WebLarkLogin.dc.html)
- Source hash: `sha256:e05e711a06190cf2`
- Page title: Web · Sign in with Lark
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `state` | enum | login / link / cancelled / address / remembered / checking / unknown / unavailable / limited / offline / mismatch / failed / expired / choice / suggest / existing / conflict / desktop / approve / cli | "login" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=login / link / cancelled / address / remembered / checking / unknown / unavailable / limited / offline / mismatch / failed / expired / choice / suggest / existing / conflict / desktop / approve / cli | web | not-started | 0 |

State screenshots (run `pnpm design:render WebLarkLogin` into `docs/design/export/WebLarkLogin/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=login | dark | `WebLarkLogin/state-login.dark.png` |
| state=login | light | `WebLarkLogin/state-login.light.png` |
| state=link | dark | `WebLarkLogin/state-link.dark.png` |
| state=link | light | `WebLarkLogin/state-link.light.png` |
| state=cancelled | dark | `WebLarkLogin/state-cancelled.dark.png` |
| state=cancelled | light | `WebLarkLogin/state-cancelled.light.png` |
| state=address | dark | `WebLarkLogin/state-address.dark.png` |
| state=address | light | `WebLarkLogin/state-address.light.png` |
| state=remembered | dark | `WebLarkLogin/state-remembered.dark.png` |
| state=remembered | light | `WebLarkLogin/state-remembered.light.png` |
| state=checking | dark | `WebLarkLogin/state-checking.dark.png` |
| state=checking | light | `WebLarkLogin/state-checking.light.png` |
| state=unknown | dark | `WebLarkLogin/state-unknown.dark.png` |
| state=unknown | light | `WebLarkLogin/state-unknown.light.png` |
| state=unavailable | dark | `WebLarkLogin/state-unavailable.dark.png` |
| state=unavailable | light | `WebLarkLogin/state-unavailable.light.png` |
| state=limited | dark | `WebLarkLogin/state-limited.dark.png` |
| state=limited | light | `WebLarkLogin/state-limited.light.png` |
| state=offline | dark | `WebLarkLogin/state-offline.dark.png` |
| state=offline | light | `WebLarkLogin/state-offline.light.png` |
| state=mismatch | dark | `WebLarkLogin/state-mismatch.dark.png` |
| state=mismatch | light | `WebLarkLogin/state-mismatch.light.png` |
| state=failed | dark | `WebLarkLogin/state-failed.dark.png` |
| state=failed | light | `WebLarkLogin/state-failed.light.png` |
| state=expired | dark | `WebLarkLogin/state-expired.dark.png` |
| state=expired | light | `WebLarkLogin/state-expired.light.png` |
| state=choice | dark | `WebLarkLogin/state-choice.dark.png` |
| state=choice | light | `WebLarkLogin/state-choice.light.png` |
| state=suggest | dark | `WebLarkLogin/state-suggest.dark.png` |
| state=suggest | light | `WebLarkLogin/state-suggest.light.png` |
| state=existing | dark | `WebLarkLogin/state-existing.dark.png` |
| state=existing | light | `WebLarkLogin/state-existing.light.png` |
| state=conflict | dark | `WebLarkLogin/state-conflict.dark.png` |
| state=conflict | light | `WebLarkLogin/state-conflict.light.png` |
| state=desktop | dark | `WebLarkLogin/state-desktop.dark.png` |
| state=desktop | light | `WebLarkLogin/state-desktop.light.png` |
| state=approve | dark | `WebLarkLogin/state-approve.dark.png` |
| state=approve | light | `WebLarkLogin/state-approve.light.png` |
| state=cli | dark | `WebLarkLogin/state-cli.dark.png` |
| state=cli | light | `WebLarkLogin/state-cli.light.png` |

## Shared components

Does not reference shared components.

## Token

`--danger`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--font-sans`, `--line`, `--line-focus`, `--radius-capsule`, `--radius-card`, `--radius-row`, `--surface-ground`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main
  - header
    - svg
    - “Sigo”
  - h1 “{{title}}”
  - p “{{body}}”
  - if `{{address}}`
    - label “Workspace address”
    - input
    - if `{{fieldError}}`
      - p role=“alert” “{{fieldError}}”
  - if `{{problem}}`
    - p role=“alert” “{{problem}}”
  - if `{{primary}}`
    - button type=“button” “{{primary}}”
  - if `{{providers}}`
    - button type=“button”
      - svg
      - “Continue with GitHub”
    - button type=“button” “Continue with Google”
  - if `{{other}}`
    - button type=“button” “{{other}}”
  - if `{{back}}`
    - button type=“button” “{{back}}”
  - if `{{server}}`
    - footer
      - button type=“button” “Use your own server”

## Copy

### Template

- “Sigo”
- “Workspace address”
- “Continue with GitHub”
- “Continue with Google”
- “Use your own server”

### Script (default data and state-switched copy)

- “Continue with Lark”
- “Sign in with Lark”
- “Ask your Workspace Owner for the address.”
- “Back”
- “Join Payments?”
- “Leen invited you to join as a Member. Sign in to continue.”
- “Other ways to sign in”
- “Sign in to Sigo”
- “See your computers and Bots from any browser.”
- “You cancelled sign-in. Try again or choose another way.”
- “You last signed in to Payments. Use the same address or enter another.”
- “Checking address…”
- “No Workspace has this address. Check the spelling or ask the Owner.”
- “This Workspace has no Lark sign-in. Ask the Owner to set it up or use another method.”
- “Too many attempts. Wait a minute and try again.”
- “You are offline. Reconnect and try again.”
- “Payments is for Acme”
- “Use your Acme account in Lark to join this Workspace.”
- “Use another account”
- “Lark could not sign you in. Ask the Owner to check the app, then try again.”
- “Your sign-in expired. Start again with Lark.”
- “New to Sigo?”
- “You signed in with Acme on Lark. If you already use Sigo, link Lark to keep your Bots and computers.”
- “I already use Sigo”
- “Create account”
- “Cancel”
- “Add another way to sign in”
- “Keep access to your account if you leave Acme or lose your Lark account.”
- “Add method”
- “Later”
- “Link Lark to your account”
- “Sign in the way you usually do. You can then use Lark to sign in to the same account.”
- “Lark is already linked”
- “This Lark account belongs to acme-zio. Switch to acme-zio to continue to Payments.”
- “Switch account”
- “Sign in on MacBook Pro”
- “Sigo on that computer asked for this. If that was not you, close this page.”
- “Sign in on MacBook Pro?”
- “Sign in as acme-zio with Lark. If you did not ask for this, close this page.”
- “Sign in MacBook Pro”
- “Sign in to Sigo CLI”
- “Continue in your browser to approve sign-in on MacBook Pro.”
