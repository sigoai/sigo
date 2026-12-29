<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · SpaceMark mark of a Space (SpaceMark)

- Source: [SpaceMark.dc.html](../SpaceMark.dc.html)
- Source hash: `sha256:740887ca853ca8ae`
- Page title: Component · Mark of a Space
- Group: Shared components
- Preview size: 48 × 48
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desk / ios / android | "ios" |
| `space` | enum | sigo / edgex-web / acme-app / explainers / media / service-api / relay | "sigo" |
| `quiet` | boolean | true / false | false |
| `size` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios / desk, space=sigo / edgex-web / acme-app / explainers / media / service-api / relay, quiet=true / false | ios | not-started | 0 |
| platform=android, space=sigo / edgex-web / acme-app / explainers / media / service-api / relay, quiet=true / false | android | not-started | 0 |

State screenshots (run `pnpm design:render SpaceMark` into `docs/design/export/SpaceMark/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, space=sigo, quiet=true | dark | `SpaceMark/platform-ios__space-sigo__quiet-true.dark.png` |
| platform=ios, space=sigo, quiet=true | light | `SpaceMark/platform-ios__space-sigo__quiet-true.light.png` |
| platform=ios, space=sigo, quiet=false | dark | `SpaceMark/platform-ios__space-sigo__quiet-false.dark.png` |
| platform=ios, space=sigo, quiet=false | light | `SpaceMark/platform-ios__space-sigo__quiet-false.light.png` |
| platform=ios, space=edgex-web, quiet=true | dark | `SpaceMark/platform-ios__space-edgex-web__quiet-true.dark.png` |
| platform=ios, space=edgex-web, quiet=true | light | `SpaceMark/platform-ios__space-edgex-web__quiet-true.light.png` |
| platform=ios, space=edgex-web, quiet=false | dark | `SpaceMark/platform-ios__space-edgex-web__quiet-false.dark.png` |
| platform=ios, space=edgex-web, quiet=false | light | `SpaceMark/platform-ios__space-edgex-web__quiet-false.light.png` |
| platform=ios, space=acme-app, quiet=true | dark | `SpaceMark/platform-ios__space-acme-app__quiet-true.dark.png` |
| platform=ios, space=acme-app, quiet=true | light | `SpaceMark/platform-ios__space-acme-app__quiet-true.light.png` |
| platform=ios, space=acme-app, quiet=false | dark | `SpaceMark/platform-ios__space-acme-app__quiet-false.dark.png` |
| platform=ios, space=acme-app, quiet=false | light | `SpaceMark/platform-ios__space-acme-app__quiet-false.light.png` |
| platform=ios, space=explainers, quiet=true | dark | `SpaceMark/platform-ios__space-explainers__quiet-true.dark.png` |
| platform=ios, space=explainers, quiet=true | light | `SpaceMark/platform-ios__space-explainers__quiet-true.light.png` |
| platform=ios, space=explainers, quiet=false | dark | `SpaceMark/platform-ios__space-explainers__quiet-false.dark.png` |
| platform=ios, space=explainers, quiet=false | light | `SpaceMark/platform-ios__space-explainers__quiet-false.light.png` |
| platform=ios, space=media, quiet=true | dark | `SpaceMark/platform-ios__space-media__quiet-true.dark.png` |
| platform=ios, space=media, quiet=true | light | `SpaceMark/platform-ios__space-media__quiet-true.light.png` |
| platform=ios, space=media, quiet=false | dark | `SpaceMark/platform-ios__space-media__quiet-false.dark.png` |
| platform=ios, space=media, quiet=false | light | `SpaceMark/platform-ios__space-media__quiet-false.light.png` |
| platform=ios, space=service-api, quiet=true | dark | `SpaceMark/platform-ios__space-service-api__quiet-true.dark.png` |
| platform=ios, space=service-api, quiet=true | light | `SpaceMark/platform-ios__space-service-api__quiet-true.light.png` |
| platform=ios, space=service-api, quiet=false | dark | `SpaceMark/platform-ios__space-service-api__quiet-false.dark.png` |
| platform=ios, space=service-api, quiet=false | light | `SpaceMark/platform-ios__space-service-api__quiet-false.light.png` |
| platform=ios, space=relay, quiet=true | dark | `SpaceMark/platform-ios__space-relay__quiet-true.dark.png` |
| platform=ios, space=relay, quiet=true | light | `SpaceMark/platform-ios__space-relay__quiet-true.light.png` |
| platform=ios, space=relay, quiet=false | dark | `SpaceMark/platform-ios__space-relay__quiet-false.dark.png` |
| platform=ios, space=relay, quiet=false | light | `SpaceMark/platform-ios__space-relay__quiet-false.light.png` |
| platform=desk, space=sigo, quiet=true | dark | `SpaceMark/platform-desk__space-sigo__quiet-true.dark.png` |
| platform=desk, space=sigo, quiet=true | light | `SpaceMark/platform-desk__space-sigo__quiet-true.light.png` |
| platform=desk, space=sigo, quiet=false | dark | `SpaceMark/platform-desk__space-sigo__quiet-false.dark.png` |
| platform=desk, space=sigo, quiet=false | light | `SpaceMark/platform-desk__space-sigo__quiet-false.light.png` |
| platform=desk, space=edgex-web, quiet=true | dark | `SpaceMark/platform-desk__space-edgex-web__quiet-true.dark.png` |
| platform=desk, space=edgex-web, quiet=true | light | `SpaceMark/platform-desk__space-edgex-web__quiet-true.light.png` |
| platform=desk, space=edgex-web, quiet=false | dark | `SpaceMark/platform-desk__space-edgex-web__quiet-false.dark.png` |
| platform=desk, space=edgex-web, quiet=false | light | `SpaceMark/platform-desk__space-edgex-web__quiet-false.light.png` |
| platform=desk, space=acme-app, quiet=true | dark | `SpaceMark/platform-desk__space-acme-app__quiet-true.dark.png` |
| platform=desk, space=acme-app, quiet=true | light | `SpaceMark/platform-desk__space-acme-app__quiet-true.light.png` |
| platform=desk, space=acme-app, quiet=false | dark | `SpaceMark/platform-desk__space-acme-app__quiet-false.dark.png` |
| platform=desk, space=acme-app, quiet=false | light | `SpaceMark/platform-desk__space-acme-app__quiet-false.light.png` |
| platform=desk, space=explainers, quiet=true | dark | `SpaceMark/platform-desk__space-explainers__quiet-true.dark.png` |
| platform=desk, space=explainers, quiet=true | light | `SpaceMark/platform-desk__space-explainers__quiet-true.light.png` |
| platform=desk, space=explainers, quiet=false | dark | `SpaceMark/platform-desk__space-explainers__quiet-false.dark.png` |
| platform=desk, space=explainers, quiet=false | light | `SpaceMark/platform-desk__space-explainers__quiet-false.light.png` |
| platform=desk, space=media, quiet=true | dark | `SpaceMark/platform-desk__space-media__quiet-true.dark.png` |
| platform=desk, space=media, quiet=true | light | `SpaceMark/platform-desk__space-media__quiet-true.light.png` |
| platform=desk, space=media, quiet=false | dark | `SpaceMark/platform-desk__space-media__quiet-false.dark.png` |
| platform=desk, space=media, quiet=false | light | `SpaceMark/platform-desk__space-media__quiet-false.light.png` |
| platform=desk, space=service-api, quiet=true | dark | `SpaceMark/platform-desk__space-service-api__quiet-true.dark.png` |
| platform=desk, space=service-api, quiet=true | light | `SpaceMark/platform-desk__space-service-api__quiet-true.light.png` |
| platform=desk, space=service-api, quiet=false | dark | `SpaceMark/platform-desk__space-service-api__quiet-false.dark.png` |
| platform=desk, space=service-api, quiet=false | light | `SpaceMark/platform-desk__space-service-api__quiet-false.light.png` |
| platform=desk, space=relay, quiet=true | dark | `SpaceMark/platform-desk__space-relay__quiet-true.dark.png` |
| platform=desk, space=relay, quiet=true | light | `SpaceMark/platform-desk__space-relay__quiet-true.light.png` |
| platform=desk, space=relay, quiet=false | dark | `SpaceMark/platform-desk__space-relay__quiet-false.dark.png` |
| platform=desk, space=relay, quiet=false | light | `SpaceMark/platform-desk__space-relay__quiet-false.light.png` |
| platform=android, space=sigo, quiet=true | dark | `SpaceMark/platform-android__space-sigo__quiet-true.dark.png` |
| platform=android, space=sigo, quiet=true | light | `SpaceMark/platform-android__space-sigo__quiet-true.light.png` |
| platform=android, space=sigo, quiet=false | dark | `SpaceMark/platform-android__space-sigo__quiet-false.dark.png` |
| platform=android, space=sigo, quiet=false | light | `SpaceMark/platform-android__space-sigo__quiet-false.light.png` |
| platform=android, space=edgex-web, quiet=true | dark | `SpaceMark/platform-android__space-edgex-web__quiet-true.dark.png` |
| platform=android, space=edgex-web, quiet=true | light | `SpaceMark/platform-android__space-edgex-web__quiet-true.light.png` |
| platform=android, space=edgex-web, quiet=false | dark | `SpaceMark/platform-android__space-edgex-web__quiet-false.dark.png` |
| platform=android, space=edgex-web, quiet=false | light | `SpaceMark/platform-android__space-edgex-web__quiet-false.light.png` |
| platform=android, space=acme-app, quiet=true | dark | `SpaceMark/platform-android__space-acme-app__quiet-true.dark.png` |
| platform=android, space=acme-app, quiet=true | light | `SpaceMark/platform-android__space-acme-app__quiet-true.light.png` |
| platform=android, space=acme-app, quiet=false | dark | `SpaceMark/platform-android__space-acme-app__quiet-false.dark.png` |
| platform=android, space=acme-app, quiet=false | light | `SpaceMark/platform-android__space-acme-app__quiet-false.light.png` |
| platform=android, space=explainers, quiet=true | dark | `SpaceMark/platform-android__space-explainers__quiet-true.dark.png` |
| platform=android, space=explainers, quiet=true | light | `SpaceMark/platform-android__space-explainers__quiet-true.light.png` |
| platform=android, space=explainers, quiet=false | dark | `SpaceMark/platform-android__space-explainers__quiet-false.dark.png` |
| platform=android, space=explainers, quiet=false | light | `SpaceMark/platform-android__space-explainers__quiet-false.light.png` |
| platform=android, space=media, quiet=true | dark | `SpaceMark/platform-android__space-media__quiet-true.dark.png` |
| platform=android, space=media, quiet=true | light | `SpaceMark/platform-android__space-media__quiet-true.light.png` |
| platform=android, space=media, quiet=false | dark | `SpaceMark/platform-android__space-media__quiet-false.dark.png` |
| platform=android, space=media, quiet=false | light | `SpaceMark/platform-android__space-media__quiet-false.light.png` |
| platform=android, space=service-api, quiet=true | dark | `SpaceMark/platform-android__space-service-api__quiet-true.dark.png` |
| platform=android, space=service-api, quiet=true | light | `SpaceMark/platform-android__space-service-api__quiet-true.light.png` |
| platform=android, space=service-api, quiet=false | dark | `SpaceMark/platform-android__space-service-api__quiet-false.dark.png` |
| platform=android, space=service-api, quiet=false | light | `SpaceMark/platform-android__space-service-api__quiet-false.light.png` |
| platform=android, space=relay, quiet=true | dark | `SpaceMark/platform-android__space-relay__quiet-true.dark.png` |
| platform=android, space=relay, quiet=true | light | `SpaceMark/platform-android__space-relay__quiet-true.light.png` |
| platform=android, space=relay, quiet=false | dark | `SpaceMark/platform-android__space-relay__quiet-false.dark.png` |
| platform=android, space=relay, quiet=false | light | `SpaceMark/platform-android__space-relay__quiet-false.light.png` |

## Shared components

Does not reference shared components.

## Token

`--fg-subtle`, `--label-blue`, `--label-teal`, `--label-violet`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- svg

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “M”
- “0Z”
