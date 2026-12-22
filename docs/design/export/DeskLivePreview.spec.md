<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Live preview window (DeskLivePreview)

- Source: [DeskLivePreview.dc.html](../DeskLivePreview.dc.html)
- Source hash: `sha256:1eb971e0638a534a`
- Page title: Desktop · Live preview window
- Group: Desktop / Web
- Preview size: 1120 × 760
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | ready / opening / slow / waking / reconnecting / offline / offlineAtOpen / serverStopped / expired / unavailable | "ready" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=ready / opening / slow / waking / reconnecting / offline / offlineAtOpen / serverStopped / expired / unavailable | desktop | not-started | 0 |

State screenshots (run `pnpm design:render DeskLivePreview` into `docs/design/export/DeskLivePreview/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=ready | dark | `DeskLivePreview/state-ready.dark.png` |
| state=ready | light | `DeskLivePreview/state-ready.light.png` |
| state=opening | dark | `DeskLivePreview/state-opening.dark.png` |
| state=opening | light | `DeskLivePreview/state-opening.light.png` |
| state=slow | dark | `DeskLivePreview/state-slow.dark.png` |
| state=slow | light | `DeskLivePreview/state-slow.light.png` |
| state=waking | dark | `DeskLivePreview/state-waking.dark.png` |
| state=waking | light | `DeskLivePreview/state-waking.light.png` |
| state=reconnecting | dark | `DeskLivePreview/state-reconnecting.dark.png` |
| state=reconnecting | light | `DeskLivePreview/state-reconnecting.light.png` |
| state=offline | dark | `DeskLivePreview/state-offline.dark.png` |
| state=offline | light | `DeskLivePreview/state-offline.light.png` |
| state=offlineAtOpen | dark | `DeskLivePreview/state-offlineAtOpen.dark.png` |
| state=offlineAtOpen | light | `DeskLivePreview/state-offlineAtOpen.light.png` |
| state=serverStopped | dark | `DeskLivePreview/state-serverStopped.dark.png` |
| state=serverStopped | light | `DeskLivePreview/state-serverStopped.light.png` |
| state=expired | dark | `DeskLivePreview/state-expired.dark.png` |
| state=expired | light | `DeskLivePreview/state-expired.light.png` |
| state=unavailable | dark | `DeskLivePreview/state-unavailable.dark.png` |
| state=unavailable | light | `DeskLivePreview/state-unavailable.light.png` |

## Shared components

Does not reference shared components.

## Token

`--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-1`, `--fg-on-tile-4`, `--fg-subtle`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--font-sans`, `--line`, `--line-control`, `--line-hair`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--surface-canvas`, `--surface-ground`, `--surface-pane`, `--surface-pane-dim`, `--surface-popover`, `--tile-1`, `--tile-4`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- div role=“group” aria-label=“Live preview window”
  - header
    - button aria-label=“Back” type=“button” title=“Back ⌘[”
      - svg
    - button aria-label=“Forward” type=“button” title=“Forward ⌘]”
      - svg
    - h1 “Apple Pay checkout”
    - “{{computer}}”
    - div role=“status”
      - if `{{reconnecting}}`
        - svg
        - “Reconnecting…”
      - if `{{offline}}` “Offline”
    - button aria-label=“Reload” type=“button” title=“Reload ⌘R”
      - svg
  - main
    - if `{{hasPage}}`
      - div aria-label=“Sample page”
        - “Fernway”
        - “Shop”
        - “Journal”
        - “Bag (2)”
        - h2 “Checkout”
        - button type=“button” “Pay with Apple Pay”
        - “or pay by card”
        - “Email”
        - “mei@example.com”
        - “Card number”
        - “4242 4242 4242 4242”
        - “Expires”
        - “08 / 29”
        - “Security code”
        - “•••”
        - button type=“button” “Pay $124.00”
        - svg
        - “Potted fern”
        - “Medium”
        - “$86.00”
        - svg
        - “Clay mug”
        - “Set of two”
        - “$32.00”
        - “Subtotal”
        - “$118.00”
        - “Shipping”
        - “$6.00”
        - “Total”
        - “$124.00”
    - if `{{offline}}`
      - div role=“status”
        - “{{computer}} is offline.”
        - “Wake it to keep using this preview.”
    - if `{{isWaiting}}`
      - div role=“status”
        - svg
        - h2 “{{title}}”
        - if `{{hasDetail}}`
          - p “{{detail}}”
        - if `{{isSlow}}`
          - button type=“button” “Try again”
    - if `{{isStopped}}`
      - div role=“alert”
        - h2 “{{title}}”
        - p “{{detail}}”
        - if `{{hasSecond}}`
          - button type=“button” “Try again”
        - button type=“button” “{{action}}”

## Copy

### Template

- “Live preview window”
- “Back”
- “Back ⌘[”
- “Forward”
- “Forward ⌘]”
- “Apple Pay checkout”
- “Reconnecting…”
- “Offline”
- “Reload”
- “Reload ⌘R”
- “Sample page”
- “Fernway”
- “Shop”
- “Journal”
- “Bag (2)”
- “Checkout”
- “Pay with Apple Pay”
- “or pay by card”
- “Email”
- “mei@example.com”
- “Card number”
- “4242 4242 4242 4242”
- “Expires”
- “08 / 29”
- “Security code”
- “•••”
- “Pay $124.00”
- “Potted fern”
- “Medium”
- “$86.00”
- “Clay mug”
- “Set of two”
- “$32.00”
- “Subtotal”
- “$118.00”
- “Shipping”
- “$6.00”
- “Total”
- “$124.00”
- “{{computer}} is offline.”
- “Wake it to keep using this preview.”
- “Try again”

### Script (default data and state-switched copy)

- “Cloud computer”
- “zio's MacBook Air”
- “Opening preview…”
- “This is taking longer than usual.”
- “Waking Cloud computer…”
- “This usually takes about 5 seconds.”
- “is offline”
- “Wake it and check its internet connection. The preview opens by itself when it's back.”
- “Try again”
- “The preview server stopped”
- “Start it again in its terminal. The preview comes back by itself.”
- “Open terminal”
- “This preview has ended”
- “Sigo could not renew it. Reopen it to go back to the page you were on.”
- “Reopen preview”
- “This preview is no longer available”
- “Its delivery was removed or has nothing to show. Go back to the Bot to see what changed.”
- “Go to Bot”
