<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · Sign in with Lark (WebLarkLogin)

- Source: [WebLarkLogin.dc.html](../WebLarkLogin.dc.html)
- Source hash: `sha256:d6cdcf3ac9574091`
- Page title: Web · Sign in with Lark
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `state` | enum | login / link / cancelled / address / remembered / checking / unknown / unavailable / limited / offline / mismatch / failed / expired / choice / suggest / existing / conflict / desktop / approve / cli / returning / longName / opening / unfinished / signedIn | "login" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=login / link / cancelled / address / remembered / checking / unknown / unavailable / limited / offline / mismatch / failed / expired / choice / suggest / existing / conflict / desktop / approve / cli | web | partial | 5 |
| state=returning / longName | web | partial | 1 |
| state=opening / unfinished / signedIn | web | partial | 0 |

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
| state=returning | dark | `WebLarkLogin/state-returning.dark.png` |
| state=returning | light | `WebLarkLogin/state-returning.light.png` |
| state=longName | dark | `WebLarkLogin/state-longName.dark.png` |
| state=longName | light | `WebLarkLogin/state-longName.light.png` |
| state=opening | dark | `WebLarkLogin/state-opening.dark.png` |
| state=opening | light | `WebLarkLogin/state-opening.light.png` |
| state=unfinished | dark | `WebLarkLogin/state-unfinished.dark.png` |
| state=unfinished | light | `WebLarkLogin/state-unfinished.light.png` |
| state=signedIn | dark | `WebLarkLogin/state-signedIn.dark.png` |
| state=signedIn | light | `WebLarkLogin/state-signedIn.light.png` |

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
    - “sigo.sh/lark/”
    - input aria-label=“Workspace name” placeholder=“workspace-name”
    - if `{{fieldError}}`
      - p role=“alert” “{{fieldError}}”
  - if `{{problem}}`
    - p role=“alert” “{{problem}}”
  - if `{{known}}`
    - button type=“button”
      - img
      - “Continue with Lark”
      - “Last used”
  - if `{{larkFirst}}`
    - button type=“button”
      - img
      - “{{larkFirst}}”
  - if `{{primary}}`
    - button type=“button” “{{primary}}”
  - if `{{providers}}`
    - button type=“button”
      - svg
      - “Continue with GitHub”
    - button type=“button”
      - img
      - “Continue with Google”
  - if `{{larkLast}}`
    - button type=“button”
      - img
      - “Continue with Lark”
  - if `{{other}}`
    - button type=“button” “{{other}}”
  - if `{{known}}`
    - p “Lark signs you in to {{known}}.”
    - button type=“button” “Use another Workspace”
  - if `{{back}}`
    - button type=“button” “{{back}}”
  - if `{{server}}`
    - footer
      - button type=“button” “Use your own server”

## Copy

### Template

- “Sigo”
- “sigo.sh/lark/”
- “Workspace name”
- “workspace-name”
- “Continue with Lark”
- “Last used”
- “Continue with GitHub”
- “Continue with Google”
- “Lark signs you in to {{known}}.”
- “Use another Workspace”
- “Use your own server”

### Script (default data and state-switched copy)

- “data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjI2IDAgNjcwIDY3MCI+PHBhdGggZmlsbD0iIzAwRDZCOSIgZD0iTTE1MyA4Mkg0MjJRNDM4IDgyIDQ0OSA5NkM0ODIgMTM4IDUwNyAxODUgNTE3IDIzNEw0MzQgMjg0IDM3MyAzNDRDMzE1IDI0MCAyNDIgMTU3IDE1MCA5MlExNDMgODQgMTUzIDgyWiI+PC9wYXRoPjxwYXRoIGZpbGw9IiMxMzNDOUEiIGQ9Ik0yOTIgNDAyQzMyMiAzODcgMzUwIDM2NiAzNzMgMzQ0TDQzNCAyODRDNDk3IDIyMiA1OTAgMjA2IDY3NCAyNDZDNjU3IDI2MyA2NDMgMjgyIDYzMyAzMDNMNTk3IDM3NEM1NjUgNDQwIDUwMCA0NzAgNDMwIDQ1MkMzODAgNDM5IDMzNSA0MjEgMjkyIDQwMloiPjwvcGF0aD48cGF0aCBmaWxsPSIjMzM3MEZGIiBkPSJNNDggMjM0UTUxIDIyNiA1OCAyMzJDMTU1IDMzMyAyODUgNDE0IDQzMCA0NTJDNTAwIDQ3MCA1NjUgNDQwIDU5NyAzNzRDNDkwIDU5MCAyNTAgNjQwIDYzIDUxOFE0OCA1MDcgNDggNDkwWiI+PC9wYXRoPjwvc3ZnPg==”
- “data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxNiIgaGVpZ2h0PSIxNiIgdmlld0JveD0iMCAwIDI0IDI0Ij48cGF0aCBmaWxsPSIjNDI4NUY0IiBkPSJNMjMuNDkgMTIuMjdjMC0uNzktLjA3LTEuNTQtLjE5LTIuMjdIMTJ2NC41MWg2LjQ3Yy0uMjkgMS40OC0xLjE0IDIuNzMtMi40IDMuNTh2M2gzLjg2YzIuMjYtMi4wOSAzLjU2LTUuMTcgMy41Ni04LjgyeiI+PC9wYXRoPjxwYXRoIGZpbGw9IiMzNEE4NTMiIGQ9Ik0xMiAyNGMzLjI0IDAgNS45NS0xLjA4IDcuOTMtMi45MWwtMy44Ni0zYy0xLjA4LjcyLTIuNDUgMS4xNi00LjA3IDEuMTYtMy4xMyAwLTUuNzgtMi4xMS02LjczLTQuOTZIMS4yOXYzLjA5QzMuMjYgMjEuMyA3LjMxIDI0IDEyIDI0eiI+PC9wYXRoPjxwYXRoIGZpbGw9IiNGQkJDMDUiIGQ9Ik01LjI3IDE0LjI5Yy0uMjUtLjcyLS4zOC0xLjQ5LS4zOC0yLjI5cy4xNC0xLjU3LjM4LTIuMjlWNi42MkgxLjI5Qy40NyA4LjI0IDAgMTAuMDYgMCAxMnMuNDcgMy43NiAxLjI5IDUuMzhsMy45OC0zLjA5eiI+PC9wYXRoPjxwYXRoIGZpbGw9IiNFQTQzMzUiIGQ9Ik0xMiA0Ljc1YzEuNzcgMCAzLjM1LjYxIDQuNiAxLjhsMy40Mi0zLjQyQzE3Ljk1IDEuMTkgMTUuMjQgMCAxMiAwIDcuMzEgMCAzLjI2IDIuNyAxLjI5IDYuNjJsMy45OCAzLjA5Yy45NS0yLjg1IDMuNi00Ljk2IDYuNzMtNC45NnoiPjwvcGF0aD48L3N2Zz4=”
- “Continue with Lark”
- “Sign in with Lark”
- “Enter your Workspace name or paste its sign-in link.”
- “Back”
- “Join Payments?”
- “Leen invited you to join as a Member. Sign in to continue.”
- “Other ways to sign in”
- “Sign in to Sigo”
- “See your computers and Bots from any browser.”
- “Payments”
- “Payments and Settlement Operations for Asia Pacific”
- “Use your company account in Lark.”
- “Opening Lark…”
- “Sign in to Payments”
- “Sign-in is not finished. Continue in Lark or choose another way.”
- “Continue to Payments”
- “You are signed in as acme-zio. Continue with Lark to link your company account to it.”
- “Use another account”
- “You cancelled sign-in. Try again or choose another way.”
- “You last signed in to Payments. Continue or enter another Workspace.”
- “Checking…”
- “Sigo could not find this Workspace. Check the name or ask the Owner for the sign-in link.”
- “This Workspace has no Lark sign-in. Ask the Owner to set it up or use another method.”
- “Too many attempts. Wait a minute and try again.”
- “You are offline. Reconnect and try again.”
- “Payments is for Acme”
- “Use your Acme account in Lark to join this Workspace.”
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
