<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · Lark on a narrow screen (WebLarkNarrow)

- Source: [WebLarkNarrow.dc.html](../WebLarkNarrow.dc.html)
- Source hash: `sha256:9efe0c42d3454b71`
- Page title: Web · Lark on a narrow screen
- Group: Desktop / Web
- Preview size: 320 × 640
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
| state=login / link / cancelled / address / remembered / checking / unknown / unavailable / limited / offline / mismatch / failed / expired / choice / suggest / existing / conflict / desktop / approve / cli | web | partial | 4 |
| state=returning / longName | web | partial | 1 |
| state=opening / unfinished / signedIn | web | partial | 0 |

State screenshots (run `pnpm design:render WebLarkNarrow` into `docs/design/export/WebLarkNarrow/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=login | dark | `WebLarkNarrow/state-login.dark.png` |
| state=login | light | `WebLarkNarrow/state-login.light.png` |
| state=link | dark | `WebLarkNarrow/state-link.dark.png` |
| state=link | light | `WebLarkNarrow/state-link.light.png` |
| state=cancelled | dark | `WebLarkNarrow/state-cancelled.dark.png` |
| state=cancelled | light | `WebLarkNarrow/state-cancelled.light.png` |
| state=address | dark | `WebLarkNarrow/state-address.dark.png` |
| state=address | light | `WebLarkNarrow/state-address.light.png` |
| state=remembered | dark | `WebLarkNarrow/state-remembered.dark.png` |
| state=remembered | light | `WebLarkNarrow/state-remembered.light.png` |
| state=checking | dark | `WebLarkNarrow/state-checking.dark.png` |
| state=checking | light | `WebLarkNarrow/state-checking.light.png` |
| state=unknown | dark | `WebLarkNarrow/state-unknown.dark.png` |
| state=unknown | light | `WebLarkNarrow/state-unknown.light.png` |
| state=unavailable | dark | `WebLarkNarrow/state-unavailable.dark.png` |
| state=unavailable | light | `WebLarkNarrow/state-unavailable.light.png` |
| state=limited | dark | `WebLarkNarrow/state-limited.dark.png` |
| state=limited | light | `WebLarkNarrow/state-limited.light.png` |
| state=offline | dark | `WebLarkNarrow/state-offline.dark.png` |
| state=offline | light | `WebLarkNarrow/state-offline.light.png` |
| state=mismatch | dark | `WebLarkNarrow/state-mismatch.dark.png` |
| state=mismatch | light | `WebLarkNarrow/state-mismatch.light.png` |
| state=failed | dark | `WebLarkNarrow/state-failed.dark.png` |
| state=failed | light | `WebLarkNarrow/state-failed.light.png` |
| state=expired | dark | `WebLarkNarrow/state-expired.dark.png` |
| state=expired | light | `WebLarkNarrow/state-expired.light.png` |
| state=choice | dark | `WebLarkNarrow/state-choice.dark.png` |
| state=choice | light | `WebLarkNarrow/state-choice.light.png` |
| state=suggest | dark | `WebLarkNarrow/state-suggest.dark.png` |
| state=suggest | light | `WebLarkNarrow/state-suggest.light.png` |
| state=existing | dark | `WebLarkNarrow/state-existing.dark.png` |
| state=existing | light | `WebLarkNarrow/state-existing.light.png` |
| state=conflict | dark | `WebLarkNarrow/state-conflict.dark.png` |
| state=conflict | light | `WebLarkNarrow/state-conflict.light.png` |
| state=desktop | dark | `WebLarkNarrow/state-desktop.dark.png` |
| state=desktop | light | `WebLarkNarrow/state-desktop.light.png` |
| state=approve | dark | `WebLarkNarrow/state-approve.dark.png` |
| state=approve | light | `WebLarkNarrow/state-approve.light.png` |
| state=cli | dark | `WebLarkNarrow/state-cli.dark.png` |
| state=cli | light | `WebLarkNarrow/state-cli.light.png` |
| state=returning | dark | `WebLarkNarrow/state-returning.dark.png` |
| state=returning | light | `WebLarkNarrow/state-returning.light.png` |
| state=longName | dark | `WebLarkNarrow/state-longName.dark.png` |
| state=longName | light | `WebLarkNarrow/state-longName.light.png` |
| state=opening | dark | `WebLarkNarrow/state-opening.dark.png` |
| state=opening | light | `WebLarkNarrow/state-opening.light.png` |
| state=unfinished | dark | `WebLarkNarrow/state-unfinished.dark.png` |
| state=unfinished | light | `WebLarkNarrow/state-unfinished.light.png` |
| state=signedIn | dark | `WebLarkNarrow/state-signedIn.dark.png` |
| state=signedIn | light | `WebLarkNarrow/state-signedIn.light.png` |

## Shared components

- **WebLarkLogin** (theme={{theme}}, state={{state}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **WebLarkLogin**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

The script has no copy.
