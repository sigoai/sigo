<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · Join a Space (WebSpaceJoin)

- Source: [WebSpaceJoin.dc.html](../WebSpaceJoin.dc.html)
- Source hash: `sha256:c0bd935abc49ef25`
- Page title: Join a Space
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | signedOut / ready / otherAccount / upgrade / expired / revoked / linkOff / alreadyMember / joined | "ready" |
| `source` | enum | invitation / link | "invitation" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=signedOut / ready / otherAccount / upgrade / expired / revoked / alreadyMember / joined, source=invitation | web | implemented | 0 |
| state=linkOff, source=invitation | web | not-started | 0 |
| state=signedOut / ready / upgrade / linkOff / alreadyMember / joined, source=link | web | implemented | 0 |
| state=otherAccount / expired / revoked, source=link | web | not-started | 0 |
| state=signedOut / ready / otherAccount / upgrade / expired / revoked / alreadyMember / joined, source=invitation | desktop | implemented | 0 |
| state=linkOff, source=invitation | desktop | not-started | 0 |
| state=signedOut / ready / upgrade / linkOff / alreadyMember / joined, source=link | desktop | implemented | 0 |
| state=otherAccount / expired / revoked, source=link | desktop | not-started | 0 |

State screenshots (run `pnpm design:render WebSpaceJoin` into `docs/design/export/WebSpaceJoin/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=signedOut, source=invitation | dark | `WebSpaceJoin/state-signedOut__source-invitation.dark.png` |
| state=signedOut, source=invitation | light | `WebSpaceJoin/state-signedOut__source-invitation.light.png` |
| state=ready, source=invitation | dark | `WebSpaceJoin/state-ready__source-invitation.dark.png` |
| state=ready, source=invitation | light | `WebSpaceJoin/state-ready__source-invitation.light.png` |
| state=otherAccount, source=invitation | dark | `WebSpaceJoin/state-otherAccount__source-invitation.dark.png` |
| state=otherAccount, source=invitation | light | `WebSpaceJoin/state-otherAccount__source-invitation.light.png` |
| state=upgrade, source=invitation | dark | `WebSpaceJoin/state-upgrade__source-invitation.dark.png` |
| state=upgrade, source=invitation | light | `WebSpaceJoin/state-upgrade__source-invitation.light.png` |
| state=expired, source=invitation | dark | `WebSpaceJoin/state-expired__source-invitation.dark.png` |
| state=expired, source=invitation | light | `WebSpaceJoin/state-expired__source-invitation.light.png` |
| state=revoked, source=invitation | dark | `WebSpaceJoin/state-revoked__source-invitation.dark.png` |
| state=revoked, source=invitation | light | `WebSpaceJoin/state-revoked__source-invitation.light.png` |
| state=alreadyMember, source=invitation | dark | `WebSpaceJoin/state-alreadyMember__source-invitation.dark.png` |
| state=alreadyMember, source=invitation | light | `WebSpaceJoin/state-alreadyMember__source-invitation.light.png` |
| state=joined, source=invitation | dark | `WebSpaceJoin/state-joined__source-invitation.dark.png` |
| state=joined, source=invitation | light | `WebSpaceJoin/state-joined__source-invitation.light.png` |
| state=linkOff, source=invitation | dark | `WebSpaceJoin/state-linkOff__source-invitation.dark.png` |
| state=linkOff, source=invitation | light | `WebSpaceJoin/state-linkOff__source-invitation.light.png` |
| state=signedOut, source=link | dark | `WebSpaceJoin/state-signedOut__source-link.dark.png` |
| state=signedOut, source=link | light | `WebSpaceJoin/state-signedOut__source-link.light.png` |
| state=ready, source=link | dark | `WebSpaceJoin/state-ready__source-link.dark.png` |
| state=ready, source=link | light | `WebSpaceJoin/state-ready__source-link.light.png` |
| state=upgrade, source=link | dark | `WebSpaceJoin/state-upgrade__source-link.dark.png` |
| state=upgrade, source=link | light | `WebSpaceJoin/state-upgrade__source-link.light.png` |
| state=linkOff, source=link | dark | `WebSpaceJoin/state-linkOff__source-link.dark.png` |
| state=linkOff, source=link | light | `WebSpaceJoin/state-linkOff__source-link.light.png` |
| state=alreadyMember, source=link | dark | `WebSpaceJoin/state-alreadyMember__source-link.dark.png` |
| state=alreadyMember, source=link | light | `WebSpaceJoin/state-alreadyMember__source-link.light.png` |
| state=joined, source=link | dark | `WebSpaceJoin/state-joined__source-link.dark.png` |
| state=joined, source=link | light | `WebSpaceJoin/state-joined__source-link.light.png` |
| state=otherAccount, source=link | dark | `WebSpaceJoin/state-otherAccount__source-link.dark.png` |
| state=otherAccount, source=link | light | `WebSpaceJoin/state-otherAccount__source-link.light.png` |
| state=expired, source=link | dark | `WebSpaceJoin/state-expired__source-link.dark.png` |
| state=expired, source=link | light | `WebSpaceJoin/state-expired__source-link.light.png` |
| state=revoked, source=link | dark | `WebSpaceJoin/state-revoked__source-link.dark.png` |
| state=revoked, source=link | light | `WebSpaceJoin/state-revoked__source-link.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--accent-dim`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-primary`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-regular`, `--fill-strong`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-tile`, `--status-active`, `--status-active-dim`, `--status-done`, `--surface-card`, `--surface-ground`, `--tile-1`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- header
  - svg
  - “Sigo”
  - if `{{signedIn}}`
    - a aria-label=“{{accountLabel}}”
      - “M”
      - “{{accountEmail}}”
- main
  - section aria-label=“{{heading}}”
    - if `{{showSpace}}`
      - “P”
      - if `{{isJoined}}`
        - svg
      - “Payments”
    - if `{{showGlyph}}`
      - if `{{isExpired}}`
        - svg
      - if `{{isRevoked}}`
        - svg
      - if `{{isLinkOff}}`
        - svg
    - h1 “{{heading}}”
    - if `{{hasSub}}`
      - p “{{sub}}”
    - if `{{showPeople}}`
      - each `{{avatars}}` as `p` “{{p.letter}}”
      - “Leen, Ken, and 3 others are here”
    - if `{{showNotice}}`
      - div role=“status”
        - svg
        - p “{{notice}}”
    - if `{{showActions}}`
      - button type=“button” “{{primary}}”
      - if `{{hasSecondary}}`
        - button type=“button” “{{secondary}}”
    - if `{{isSignedOut}}`
      - h2 “Sign in to join”
      - button type=“button”
        - svg
        - “Continue with GitHub”
      - button type=“button”
        - svg
        - “Continue with Google”
      - if `{{isInvitation}}`
        - p “Invitation for mei@example.com”
    - if `{{isJoined}}`
      - p role=“status”
        - svg
        - “Opening Payments…”
    - if `{{showDisclosure}}`
      - p “You'll see every Task, Page, Design, and published evidence here, including what already exists.”
- footer “Server · Official”

## Copy

### Template

- “Sigo”
- “M”
- “P”
- “Payments”
- “Leen, Ken, and 3 others are here”
- “Sign in to join”
- “Continue with GitHub”
- “Continue with Google”
- “Invitation for mei@example.com”
- “Opening Payments…”
- “You'll see every Task, Page, Design, and published evidence here, including what already exists.”
- “Server · Official”

### Script (default data and state-switched copy)

- “Leen invited you to join Payments as a Member”
- “You're invited to join Payments”
- “This invitation expired”
- “This invitation is no longer valid”
- “This invite link no longer works”
- “You're already in Payments”
- “You joined Payments”
- “Ask Leen for a new one.”
- “This invitation was sent to mei@example.com. You're signed in as mei.w@gmail.com.”
- “You're already a member of Design Crit. On Free, you can join one other Space as a Member.”
- “Join Payments”
- “Join as mei.w@gmail.com”
- “Upgrade to join”
- “Request access”
- “Open Payments”
- “Decline”
- “Use another account”
- “Not now”
- “mei.w@gmail.com”
- “mei@example.com”
- “Signed in as”
- “L”
- “K”
- “A”
