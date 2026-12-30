<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Accounts (IOSAccounts)

- Source: [IOSAccounts.dc.html](../IOSAccounts.dc.html)
- Source hash: `sha256:d1060b820a56d4b5`
- Page title: iOS · Accounts
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | open / one / add / adding / addFailed / long | "open" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=open / one / add / adding / addFailed / long | ios | partial | 0 |

State screenshots (run `pnpm design:render IOSAccounts` into `docs/design/export/IOSAccounts/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=open | dark | `IOSAccounts/state-open.dark.png` |
| state=open | light | `IOSAccounts/state-open.light.png` |
| state=one | dark | `IOSAccounts/state-one.dark.png` |
| state=one | light | `IOSAccounts/state-one.light.png` |
| state=add | dark | `IOSAccounts/state-add.dark.png` |
| state=add | light | `IOSAccounts/state-add.light.png` |
| state=adding | dark | `IOSAccounts/state-adding.dark.png` |
| state=adding | light | `IOSAccounts/state-adding.light.png` |
| state=addFailed | dark | `IOSAccounts/state-addFailed.dark.png` |
| state=addFailed | light | `IOSAccounts/state-addFailed.light.png` |
| state=long | dark | `IOSAccounts/state-long.dark.png` |
| state=long | light | `IOSAccounts/state-long.light.png` |

## Shared components

- **IOSSettings** (theme={{theme}}, platform=ios, state=open)
- **IOSStateEmpty** (theme={{theme}}, state={{ways}}, ways=true)

## Token

`--fg`, `--fg-muted`, `--fill-scrim`, `--fill-strong`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **IOSSettings**
- section role=“dialog” aria-label=“{{title}}” aria-modal=“true”
  - header
    - h1 “{{title}}”
    - button aria-label=“Close” type=“button”
      - svg
  - if `{{list}}`
    - each `{{people}}` as `p`
      - button aria-label=“{{p.name}}, {{p.mail}}” aria-pressed=“{{p.on}}” type=“button”
        - “{{p.letter}}”
        - “{{p.name}}”
        - “{{p.mail}}”
        - if `{{p.tick}}`
          - svg
    - button type=“button”
      - svg
      - “Add account”
  - if `{{adding}}`
    - p “zio-314 stays signed in.”
    - component **IOSStateEmpty**

## Copy

### Template

- “Close”
- “{{p.name}}, {{p.mail}}”
- “Add account”
- “zio-314 stays signed in.”

### Script (default data and state-switched copy)

- “zio@example.com”
- “platform-engineering-on-call@acme.example”
- “zio@work.example”
- “Add account”
- “Accounts”
