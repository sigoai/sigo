---
id: 0104
title: "Desktop sign-in browser flow: simultaneous Web account session, Connected to Sigo landing page, Continue as, and Last used"
group: Connection and account (decided 2026-12-10)
date: 2026-12-10
---

# 0104 Desktop sign-in browser flow: simultaneous Web account session, Connected to Sigo landing page, Continue as, and Last used

> [ADR-0094](../../adr/0094-desktop-sign-in-through-the-accounts-service.md) replaces the app URL callback, browser retry link, and Desktop completion signal for the new sign-in contract. The browser continues to offer an explicit account choice, and Web and Desktop Account sessions remain independent.

> 2026-12-10 (SIGO-548 / SIGO-549): supplements [0080](./0080-no-welcome-sign-in-in-settings.md) for the browser half of Desktop sign-in. Boards: `WebPair` (`mode` axis: `web`, `desktop`, `desktopContinue`; `lastUsed` axis: `none`, `github`, `google`) and `WebDesktopConnected` (`state` axis: `success`, `webFailed`, `oauthFailed`).

## Background

[0080](./0080-no-welcome-sign-in-in-settings.md) moved Desktop sign-in into `Settings > Account and devices` with a single `Sign in` button that opens the system browser to choose a provider. After OAuth completed, the server cleared its session cookies and redirected straight to the `sh.sigo.desktop:` deep link. That left four browser-side rough edges:

- The browser stayed on `/login` with no confirmation that sign-in finished; dismissing the browser's "Open Sigo?" prompt left no way to retry opening Desktop from the tab.
- The browser on Web remained signed out even though the person just finished GitHub or Google authorization there.
- When the browser already held a Web Account session, starting Desktop sign-in still forced another full OAuth provider round-trip.
- `/login` did not name which computer was requesting sign-in, and offered no hint about which provider was last used in this browser.

## Decision

- **Desktop side stays as in 0080.** The Account page phases (`signedOut`, `signingIn`, `failed`, `cliLinked`), single `Sign in` entry, deep-link callback parsing, and staying on Account after sign-in are unchanged. The only Desktop-side addition is sending the optional validated Computer name parameter when opening the browser, for display only (never used for trust decisions).
- **One Desktop sign-in yields two independent Account sessions.** When the service has a configured Web origin, completing Desktop OAuth issues both the PKCE-bound one-time Desktop authorization code and a one-time Web handoff token, then redirects to Web `/desktop/connected` (`WebDesktopConnected`) with credentials in the URL fragment. Redeeming the Web token creates a Web Account session independent from the Desktop Account session: signing out or revoking one never signs out the other, and gaining a Web Account session never creates a Trusted device on any computer. Self-hosted services without a configured Web origin keep the existing direct redirect to `sh.sigo.desktop:/auth/callback` (Desktop-only sign-in).
- **`Connected to Sigo` landing page (`/desktop/connected`, board `WebDesktopConnected`).** On load, the page reads and immediately strips credentials from the URL fragment via `history.replaceState`, keeping the Desktop deep link only in memory. It triggers the deep link once automatically and keeps a persistent `Open Sigo` button to retry. Three states:
  - `success`: top bar shows the signed-in user avatar and name; centered card shows avatar with a `status-done` checkmark badge, `Connected to Sigo`, name and email, primary `Open Sigo` button, `Didn't open? Download Sigo` link (`https://github.com/sigoai/sigo/releases/latest`), and `You can close this tab.`
  - `webFailed`: Web one-time token exchange failed, but the Desktop authorization code is still valid. Top bar shows no avatar; card shows `Connected to Sigo`, an inline `status-active-dim` notice explaining that browser sign-in did not complete while Desktop can still finish, the `Open Sigo` button, `Didn't open? Download Sigo`, and `You can close this tab after Sigo opens.`
  - `oauthFailed`: OAuth was canceled or failed, and Desktop was notified to stop waiting. Top bar shows no avatar; card shows `Sign-in did not complete`, an inline `status-attention-dim` error alert, a primary `Try again` button, and `You can also start again from Sigo Desktop.`
- **`/login` Desktop context and `Continue as` (board `WebPair`, `mode=desktop` / `desktopContinue`).** When `/login` receives Desktop sign-in parameters and a valid Computer name, the heading reads `Sign in to Sigo Desktop on <Computer>` (falling back to `Sign in to Sigo Desktop` if the name is omitted or invalid).
  - When the browser has no active Web Account session (`mode=desktop`), `/login` shows the provider buttons with a subtitle explaining that signing in connects this computer and keeps the account signed in on this browser.
  - When the browser already has an active Web Account session (`mode=desktopContinue`), `/login` shows the signed-in account preview (avatar, name, email), a primary `Continue as <avatar name>` button, and a secondary `Use another account` button. `Continue as` requires an explicit click (never auto-authorizes on load) so untrusted links cannot silently sign in a Desktop app. Clicking `Continue as` exchanges the existing Web Bearer session for a fresh PKCE-bound Desktop authorization code and navigates to `/desktop/connected`; if the Web session has expired, the page falls back to the provider chooser. Clicking `Use another account` switches to the provider chooser and replaces the browser's Web session on completion.
- **`Last used` provider badge (board `WebPair`, `lastUsed=github` / `google`).** Clicking a provider on `/login` stores the chosen provider per service in browser `localStorage` only (never uploaded to the service). On later visits to `/login` for that service, a quiet `Last used` capsule tag appears inside the matching provider button (`--fill-primary-dim` + `--fg-on-accent` on the primary accent button; `--surface-card` + `--fg-muted` with a hairline `--line` border on secondary buttons).

## Rationale

- Landing on a dedicated `Connected to Sigo` page matches native-app browser handoff expectations (Raycast, Linear, Figma, Slack) and gives people a reliable retry path when the browser confirmation prompt is dismissed.
- Signing Web in alongside Desktop eliminates the confusing gap where completing OAuth in a browser left sigo.sh signed out, while keeping the two Account sessions independent preserves clean per-client sign-out and revocation.
- Requiring an explicit click on `Continue as` balances one-click convenience for signed-in browser users with protection against unsolicited Desktop authorization links.
- Keeping `Last used` in browser-local storage helps people with multiple accounts pick the right provider without sending extra state to the server.

## Superseded decisions

None. [0080](./0080-no-welcome-sign-in-in-settings.md) stands for the Desktop Account page and sign-in entry; this decision specifies the browser side of that flow.

## Corresponding check rules

Pending check: verified by `pnpm design:check`, `pnpm design:render WebPair`, `pnpm design:render WebDesktopConnected`, and design review on SIGO-550, SIGO-551, and SIGO-552. Boards: `WebPair`, `WebDesktopConnected`.
