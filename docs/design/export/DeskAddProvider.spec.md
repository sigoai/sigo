<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Add provider (DeskAddProvider)

- Source: [DeskAddProvider.dc.html](../DeskAddProvider.dc.html)
- Source hash: `sha256:df551470e4abe328`
- Page title: Desktop · Add provider
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `step` | enum | list / connect / filled / wrongProvider / verifying / failed / connected / custom / manage / replace / disconnect | "list" |
| `error` | enum | invalidKey / outOfCredit / rateLimited / modelUnavailable / toolUnsupported / network | "invalidKey" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, step=list / connect / filled / wrongProvider / verifying / connected / custom / manage / replace / disconnect, error=invalidKey | desktop | partial | 0 |
| platform=desktop, step=failed, error=invalidKey / outOfCredit / rateLimited / modelUnavailable / toolUnsupported / network | desktop | partial | 0 |
| platform=web, step=list / connect / filled / wrongProvider / verifying / connected / custom / manage / replace / disconnect, error=invalidKey | web | partial | 0 |
| platform=web, step=failed, error=invalidKey / outOfCredit / rateLimited / modelUnavailable / toolUnsupported / network | web | partial | 0 |

State screenshots (run `pnpm design:render DeskAddProvider` into `docs/design/export/DeskAddProvider/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, step=list, error=invalidKey | dark | `DeskAddProvider/platform-desktop__step-list__error-invalidKey.dark.png` |
| platform=desktop, step=list, error=invalidKey | light | `DeskAddProvider/platform-desktop__step-list__error-invalidKey.light.png` |
| platform=desktop, step=connect, error=invalidKey | dark | `DeskAddProvider/platform-desktop__step-connect__error-invalidKey.dark.png` |
| platform=desktop, step=connect, error=invalidKey | light | `DeskAddProvider/platform-desktop__step-connect__error-invalidKey.light.png` |
| platform=desktop, step=filled, error=invalidKey | dark | `DeskAddProvider/platform-desktop__step-filled__error-invalidKey.dark.png` |
| platform=desktop, step=filled, error=invalidKey | light | `DeskAddProvider/platform-desktop__step-filled__error-invalidKey.light.png` |
| platform=desktop, step=wrongProvider, error=invalidKey | dark | `DeskAddProvider/platform-desktop__step-wrongProvider__error-invalidKey.dark.png` |
| platform=desktop, step=wrongProvider, error=invalidKey | light | `DeskAddProvider/platform-desktop__step-wrongProvider__error-invalidKey.light.png` |
| platform=desktop, step=verifying, error=invalidKey | dark | `DeskAddProvider/platform-desktop__step-verifying__error-invalidKey.dark.png` |
| platform=desktop, step=verifying, error=invalidKey | light | `DeskAddProvider/platform-desktop__step-verifying__error-invalidKey.light.png` |
| platform=desktop, step=connected, error=invalidKey | dark | `DeskAddProvider/platform-desktop__step-connected__error-invalidKey.dark.png` |
| platform=desktop, step=connected, error=invalidKey | light | `DeskAddProvider/platform-desktop__step-connected__error-invalidKey.light.png` |
| platform=desktop, step=custom, error=invalidKey | dark | `DeskAddProvider/platform-desktop__step-custom__error-invalidKey.dark.png` |
| platform=desktop, step=custom, error=invalidKey | light | `DeskAddProvider/platform-desktop__step-custom__error-invalidKey.light.png` |
| platform=desktop, step=manage, error=invalidKey | dark | `DeskAddProvider/platform-desktop__step-manage__error-invalidKey.dark.png` |
| platform=desktop, step=manage, error=invalidKey | light | `DeskAddProvider/platform-desktop__step-manage__error-invalidKey.light.png` |
| platform=desktop, step=replace, error=invalidKey | dark | `DeskAddProvider/platform-desktop__step-replace__error-invalidKey.dark.png` |
| platform=desktop, step=replace, error=invalidKey | light | `DeskAddProvider/platform-desktop__step-replace__error-invalidKey.light.png` |
| platform=desktop, step=disconnect, error=invalidKey | dark | `DeskAddProvider/platform-desktop__step-disconnect__error-invalidKey.dark.png` |
| platform=desktop, step=disconnect, error=invalidKey | light | `DeskAddProvider/platform-desktop__step-disconnect__error-invalidKey.light.png` |
| platform=desktop, step=failed, error=invalidKey | dark | `DeskAddProvider/platform-desktop__step-failed__error-invalidKey.dark.png` |
| platform=desktop, step=failed, error=invalidKey | light | `DeskAddProvider/platform-desktop__step-failed__error-invalidKey.light.png` |
| platform=desktop, step=failed, error=outOfCredit | dark | `DeskAddProvider/platform-desktop__step-failed__error-outOfCredit.dark.png` |
| platform=desktop, step=failed, error=outOfCredit | light | `DeskAddProvider/platform-desktop__step-failed__error-outOfCredit.light.png` |
| platform=desktop, step=failed, error=rateLimited | dark | `DeskAddProvider/platform-desktop__step-failed__error-rateLimited.dark.png` |
| platform=desktop, step=failed, error=rateLimited | light | `DeskAddProvider/platform-desktop__step-failed__error-rateLimited.light.png` |
| platform=desktop, step=failed, error=modelUnavailable | dark | `DeskAddProvider/platform-desktop__step-failed__error-modelUnavailable.dark.png` |
| platform=desktop, step=failed, error=modelUnavailable | light | `DeskAddProvider/platform-desktop__step-failed__error-modelUnavailable.light.png` |
| platform=desktop, step=failed, error=toolUnsupported | dark | `DeskAddProvider/platform-desktop__step-failed__error-toolUnsupported.dark.png` |
| platform=desktop, step=failed, error=toolUnsupported | light | `DeskAddProvider/platform-desktop__step-failed__error-toolUnsupported.light.png` |
| platform=desktop, step=failed, error=network | dark | `DeskAddProvider/platform-desktop__step-failed__error-network.dark.png` |
| platform=desktop, step=failed, error=network | light | `DeskAddProvider/platform-desktop__step-failed__error-network.light.png` |
| platform=web, step=list, error=invalidKey | dark | `DeskAddProvider/platform-web__step-list__error-invalidKey.dark.png` |
| platform=web, step=list, error=invalidKey | light | `DeskAddProvider/platform-web__step-list__error-invalidKey.light.png` |
| platform=web, step=connect, error=invalidKey | dark | `DeskAddProvider/platform-web__step-connect__error-invalidKey.dark.png` |
| platform=web, step=connect, error=invalidKey | light | `DeskAddProvider/platform-web__step-connect__error-invalidKey.light.png` |
| platform=web, step=filled, error=invalidKey | dark | `DeskAddProvider/platform-web__step-filled__error-invalidKey.dark.png` |
| platform=web, step=filled, error=invalidKey | light | `DeskAddProvider/platform-web__step-filled__error-invalidKey.light.png` |
| platform=web, step=wrongProvider, error=invalidKey | dark | `DeskAddProvider/platform-web__step-wrongProvider__error-invalidKey.dark.png` |
| platform=web, step=wrongProvider, error=invalidKey | light | `DeskAddProvider/platform-web__step-wrongProvider__error-invalidKey.light.png` |
| platform=web, step=verifying, error=invalidKey | dark | `DeskAddProvider/platform-web__step-verifying__error-invalidKey.dark.png` |
| platform=web, step=verifying, error=invalidKey | light | `DeskAddProvider/platform-web__step-verifying__error-invalidKey.light.png` |
| platform=web, step=connected, error=invalidKey | dark | `DeskAddProvider/platform-web__step-connected__error-invalidKey.dark.png` |
| platform=web, step=connected, error=invalidKey | light | `DeskAddProvider/platform-web__step-connected__error-invalidKey.light.png` |
| platform=web, step=custom, error=invalidKey | dark | `DeskAddProvider/platform-web__step-custom__error-invalidKey.dark.png` |
| platform=web, step=custom, error=invalidKey | light | `DeskAddProvider/platform-web__step-custom__error-invalidKey.light.png` |
| platform=web, step=manage, error=invalidKey | dark | `DeskAddProvider/platform-web__step-manage__error-invalidKey.dark.png` |
| platform=web, step=manage, error=invalidKey | light | `DeskAddProvider/platform-web__step-manage__error-invalidKey.light.png` |
| platform=web, step=replace, error=invalidKey | dark | `DeskAddProvider/platform-web__step-replace__error-invalidKey.dark.png` |
| platform=web, step=replace, error=invalidKey | light | `DeskAddProvider/platform-web__step-replace__error-invalidKey.light.png` |
| platform=web, step=disconnect, error=invalidKey | dark | `DeskAddProvider/platform-web__step-disconnect__error-invalidKey.dark.png` |
| platform=web, step=disconnect, error=invalidKey | light | `DeskAddProvider/platform-web__step-disconnect__error-invalidKey.light.png` |
| platform=web, step=failed, error=invalidKey | dark | `DeskAddProvider/platform-web__step-failed__error-invalidKey.dark.png` |
| platform=web, step=failed, error=invalidKey | light | `DeskAddProvider/platform-web__step-failed__error-invalidKey.light.png` |
| platform=web, step=failed, error=outOfCredit | dark | `DeskAddProvider/platform-web__step-failed__error-outOfCredit.dark.png` |
| platform=web, step=failed, error=outOfCredit | light | `DeskAddProvider/platform-web__step-failed__error-outOfCredit.light.png` |
| platform=web, step=failed, error=rateLimited | dark | `DeskAddProvider/platform-web__step-failed__error-rateLimited.dark.png` |
| platform=web, step=failed, error=rateLimited | light | `DeskAddProvider/platform-web__step-failed__error-rateLimited.light.png` |
| platform=web, step=failed, error=modelUnavailable | dark | `DeskAddProvider/platform-web__step-failed__error-modelUnavailable.dark.png` |
| platform=web, step=failed, error=modelUnavailable | light | `DeskAddProvider/platform-web__step-failed__error-modelUnavailable.light.png` |
| platform=web, step=failed, error=toolUnsupported | dark | `DeskAddProvider/platform-web__step-failed__error-toolUnsupported.dark.png` |
| platform=web, step=failed, error=toolUnsupported | light | `DeskAddProvider/platform-web__step-failed__error-toolUnsupported.light.png` |
| platform=web, step=failed, error=network | dark | `DeskAddProvider/platform-web__step-failed__error-network.dark.png` |
| platform=web, step=failed, error=network | light | `DeskAddProvider/platform-web__step-failed__error-network.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated)
- **DeskSettingsNav** (theme={{theme}}, page=models, platform={{platform}}, plan-tag=Free)

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-danger`, `--fg-subtle`, `--fill-faint`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-hair`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{isWeb}}`
- section role=“dialog” aria-label=“{{title}}” aria-modal=“{{modal}}”
  - if `{{isDesktop}}`
    - aside
      - div role=“group” aria-label=“Window controls”
        - button aria-label=“Close Settings” type=“button”
        - button aria-label=“Minimize” type=“button”
        - button aria-label=“Zoom” type=“button”
      - component **DeskSettingsNav**
  - header
    - if `{{hasBack}}`
      - button aria-label=“{{backLabel}}” type=“button”
        - svg
    - h1 “{{title}}”
    - if `{{isWeb}}`
      - button aria-label=“Close settings” type=“button”
        - svg
  - main
    - if `{{isList}}`
      - p “Bots on {{computer}} can use it right away”
      - each `{{groups}}` as `g`
        - section aria-label=“{{g.label}}”
          - h2 “{{g.label}}”
          - if `{{g.desc}}`
            - p “{{g.desc}}”
          - each `{{g.rows}}` as `r`
            - button type=“button”
              - svg role=“img” aria-label=“{{r.name}}”
              - “{{r.name}}”
              - “{{r.desc}}”
              - if `{{r.hasStatus}}` “{{r.status}}”
              - svg
    - if `{{isKeyForm}}`
      - p “{{formLead}}”
      - if `{{isReplace}}`
        - “Current key”
        - “••••4f2a”
      - label
        - “{{fieldLabel}}”
        - input aria-label=“{{fieldLabel}}” type=“password” placeholder=“Paste your key”
        - if `{{showPaste}}`
          - button type=“button” “Paste”
        - if `{{showClear}}`
          - button aria-label=“Clear key” type=“button”
            - svg
      - if `{{hasSwitch}}`
        - div role=“status”
          - svg role=“img” aria-label=“OpenRouter”
          - “This looks like an”
          - “OpenRouter”
          - “key.”
          - button type=“button” “Connect OpenRouter”
      - if `{{isFailed}}`
        - p role=“alert”
          - svg
          - “{{errorTitle}}.”
          - “{{errorBody}}”
          - if `{{hasErrorAction}}`
            - a “{{errorAction}}”
      - if `{{isVerifying}}`
        - p role=“status”
          - svg
          - “{{computer}} is sending a one-token test to {{host}}…”
      - if `{{showHelp}}`
        - a
          - “Get an API key on {{keyHost}}”
          - svg
        - p “Keys stay encrypted on {{computer}} and are only sent to {{host}}; Sigo’s servers never see them. A monthly limit in the Anthropic Console caps what a busy Bot can spend.”
      - footer
        - button type=“button” “Cancel”
        - button type=“button”
          - if `{{isVerifying}}`
            - svg
          - “{{submitLabel}}”
    - if `{{isCustom}}`
      - p “Any server that speaks the OpenAI or Anthropic API, such as Ollama, LM Studio, vLLM or a company gateway. The model must support tool calls.”
      - label
        - “Base URL”
        - input aria-label=“Base URL” type=“url”
      - “Speaks”
      - div role=“radiogroup” aria-label=“API format”
        - button role=“radio” aria-checked=“true” type=“button” “OpenAI API”
        - button role=“radio” aria-checked=“false” type=“button” “Anthropic API”
      - label
        - “API key”
        - “· optional”
        - input aria-label=“API key” type=“password”
        - button type=“button” “Paste”
      - “Model”
      - “· 3 found”
      - div role=“listbox” aria-label=“Model”
        - each `{{customModels}}` as `m`
          - div role=“option” aria-selected=“{{m.on}}”
            - “{{m.id}}”
            - if `{{m.isOn}}`
              - svg
      - footer
        - button type=“button” “Cancel”
        - button type=“button” “Verify and connect”
    - if `{{isDone}}`
      - svg
      - p “The key works on {{computer}}. Iris now thinks with Claude Sonnet 5.5.”
      - “Model for Iris”
      - “Recommended: fast, strong at code and tool use”
      - button type=“button”
        - “Claude Sonnet 5.5”
        - svg
      - footer
        - button type=“button” “Done”
    - if `{{isManage}}`
      - each `{{facts}}` as `f`
        - “{{f.label}}”
        - if `{{f.hasDot}}`
        - “{{f.value}}”
        - if `{{f.hasLink}}`
          - a “{{f.link}}”
      - footer
        - button type=“button” “Disconnect”
        - button type=“button” “Check again”
        - button type=“button” “Replace key”
    - if `{{isDisconnect}}`
      - p “The key is deleted from {{computer}}. Iris and Atlas use it; choose what they think with instead.”
      - label
        - “Switch Iris and Atlas to”
        - “Codex · coding plan”
        - svg
      - footer
        - button type=“button” “Cancel”
        - button type=“button” “Disconnect Anthropic”

## Copy

### Template

- “Window controls”
- “Close Settings”
- “Minimize”
- “Zoom”
- “Close settings”
- “Bots on {{computer}} can use it right away”
- “Current key”
- “••••4f2a”
- “Paste your key”
- “Paste”
- “Clear key”
- “OpenRouter”
- “This looks like an”
- “key.”
- “Connect OpenRouter”
- “{{errorTitle}}.”
- “{{computer}} is sending a one-token test to {{host}}…”
- “Get an API key on {{keyHost}}”
- “Keys stay encrypted on {{computer}} and are only sent to {{host}}; Sigo’s servers never see them. A monthly limit in the Anthropic Console caps what a busy Bot can spend.”
- “Cancel”
- “Any server that speaks the OpenAI or Anthropic API, such as Ollama, LM Studio, vLLM or a company gateway. The model must support tool calls.”
- “Base URL”
- “Speaks”
- “API format”
- “OpenAI API”
- “Anthropic API”
- “API key”
- “· optional”
- “Model”
- “· 3 found”
- “Verify and connect”
- “The key works on {{computer}}. Iris now thinks with Claude Sonnet 5.5.”
- “Model for Iris”
- “Recommended: fast, strong at code and tool use”
- “Claude Sonnet 5.5”
- “Done”
- “Disconnect”
- “Check again”
- “Replace key”
- “The key is deleted from {{computer}}. Iris and Atlas use it; choose what they think with instead.”
- “Switch Iris and Atlas to”
- “Codex · coding plan”
- “Disconnect Anthropic”

### Script (default data and state-switched copy)

- “M-0.00143743 24L9.56656 -1.90735e-06H15.0546L24.6226 24H19.2626L17.3106 18.96H7.29456L5.34256 24H-0.00143743ZM9.02256 14.496H15.5826L12.3026 6.064L9.02256 14.496ZM29.0386 24L19.4706 -1.90735e-06H24.7186L34.2866 24H29.0386Z”
- “M75.91 73.628V62.232c0-.96.36-1.68 1.199-2.16l22.912-13.194c3.119-1.8 6.838-2.639 10.676-2.639 14.394 0 23.511 11.157 23.511 23.032 0 .839 0 1.799-.12 2.758l-23.752-13.914c-1.439-.84-2.879-.84-4.318 0L75.91 73.627Zm53.499 44.383v-27.23c0-1.68-.72-2.88-2.159-3.719L97.142 69.55l9.836-5.638c.839-.48 1.559-.48 2.399 0l22.912 13.195c6.598 3.839 11.035 11.995 11.035 19.912 0 9.116-5.397 17.513-13.915 20.992v.001Zm-60.577-23.99-9.836-5.758c-.84-.48-1.2-1.2-1.2-2.16v-26.39c0-12.834 9.837-22.55 23.152-22.55 5.039 0 9.716 1.679 13.676 4.678L70.993 55.516c-1.44.84-2.16 2.039-2.16 3.719v34.787-.002Zm21.173 12.234L75.91 98.339V81.546l14.095-7.917 14.094 7.917v16.793l-14.094 7.916Zm9.056 36.467c-5.038 0-9.716-1.68-13.675-4.678l23.631-13.676c1.439-.839 2.159-2.038 2.159-3.718V85.863l9.956 5.757c.84.48 1.2 1.2 1.2 2.16v26.389c0 12.835-9.957 22.552-23.27 22.552v.001Zm-28.43-26.75L47.72 102.778c-6.599-3.84-11.036-11.996-11.036-19.913 0-9.236 5.518-17.513 14.034-20.992v27.35c0 1.68.72 2.879 2.16 3.718l29.989 17.393-9.837 5.638c-.84.48-1.56.48-2.399 0Zm-1.318 19.673c-13.555 0-23.512-10.196-23.512-22.792 0-.959.12-1.919.24-2.879l23.63 13.675c1.44.84 2.88.84 4.32 0l30.108-17.392v11.395c0 .96-.361 1.68-1.2 2.16l-22.912 13.194c-3.119 1.8-6.837 2.639-10.675 2.639Zm29.748 14.274c14.515 0 26.63-10.316 29.39-23.991 13.434-3.479 22.071-16.074 22.071-28.91 0-8.396-3.598-16.553-10.076-22.43.6-2.52.96-5.039.96-7.557 0-17.153-13.915-29.99-29.989-29.99-3.239 0-6.358.48-9.477 1.56-5.398-5.278-12.835-8.637-20.992-8.637-14.515 0-26.63 10.316-29.39 23.991-13.434 3.48-22.07 16.074-22.07 28.91 0 8.396 3.598 16.553 10.075 22.431-.6 2.519-.96 5.038-.96 7.556 0 17.154 13.915 29.989 29.99 29.989 3.238 0 6.357-.479 9.476-1.559 5.397 5.278 12.835 8.637 20.992 8.637Z”
- “M303.9475,17.19926c42.79734,0,77.48933,34.69327,77.48933,77.48933s-34.69199,77.48933-77.48933,77.48933l76.86166,76.86244c9.76367,9.76313,2.84903,26.45667-10.95697,26.45667h-220.88335c-71.32686,0-129.14889-57.82202-129.14889-129.14889S77.64197,17.19926,148.96884,17.19926h154.97866ZM148.96884,68.85881c-42.79607,0-77.48933,34.69327-77.48933,77.48933s34.69327,77.48933,77.48933,77.48933,77.48933-34.69327,77.48933-77.48933-34.69327-77.48933-77.48933-77.48933Z”
- “M62.4575 3.89441C61.7888 3.56726 61.501 4.1908 61.1101 4.50769C60.9763 4.60999 60.863 4.7428 60.75 4.86548C59.7727 5.9082 58.6311 6.59302 57.1394 6.51123C54.9587 6.38855 53.0969 7.07349 51.4512 8.73975C51.1013 6.68506 49.939 5.45837 48.1699 4.67126C47.2441 4.26233 46.3081 3.85352 45.6599 2.96411C45.2073 2.33032 45.084 1.625 44.8577 0.929932C44.7136 0.510864 44.5696 0.081543 44.0862 0.0098877C43.5615 -0.0718994 43.3557 0.367676 43.1501 0.735718C42.3271 2.2384 42.0083 3.89441 42.0391 5.5708C42.1111 9.34277 43.7056 12.3481 46.8738 14.4846C47.2336 14.73 47.3264 14.9753 47.2131 15.333C46.9971 16.0691 46.74 16.7847 46.5137 17.5206C46.3696 17.9908 46.1538 18.093 45.6497 17.8887C43.9114 17.1628 42.4094 16.0895 41.0825 14.7913C38.8298 12.6139 36.7932 10.2117 34.2524 8.33081C33.6558 7.89124 33.0593 7.48242 32.4421 7.09399C29.8499 4.57922 32.7815 2.5144 33.4604 2.26904C34.1702 2.01343 33.7073 1.1344 31.4133 1.14465C29.1196 1.15479 27.0212 1.92151 24.3467 2.94373C23.9558 3.09705 23.5444 3.20947 23.1226 3.30151C20.6951 2.84143 18.1748 2.73926 15.5415 3.03577C10.5835 3.58777 6.62329 5.92859 3.7124 9.92554C0.215088 14.73 -0.60791 20.1886 0.400146 25.8824C1.45972 31.8828 4.5249 36.8508 9.23608 40.7354C14.1221 44.7629 19.7488 46.7357 26.1675 46.3575C30.0659 46.1327 34.4067 45.6113 39.303 41.4713C40.5374 42.0847 41.8335 42.33 43.9834 42.514C45.6394 42.6674 47.2336 42.4323 48.468 42.1766C50.4019 41.7678 50.2683 39.9789 49.5688 39.6517C43.9009 37.0144 45.1455 38.0878 44.0142 37.2189C46.8943 33.8148 51.2351 30.278 52.9324 18.8188C53.0662 17.9091 52.9529 17.3367 52.9324 16.6006C52.9221 16.1509 53.0249 15.9771 53.5393 15.9259C54.9587 15.7625 56.3372 15.3739 57.6023 14.6788C61.2747 12.6753 62.7559 9.38367 63.1055 5.43799C63.157 4.83484 63.0952 4.2113 62.4575 3.89441ZM30.4568 39.4065C24.9639 35.0927 22.2998 33.6718 21.199 33.7332C20.1704 33.7944 20.3557 34.97 20.5818 35.7367C20.8186 36.493 21.1272 37.0144 21.5591 37.6788C21.8574 38.1184 22.0632 38.7727 21.2607 39.2633C19.4915 40.3571 16.416 38.8953 16.272 38.8237C12.6924 36.718 9.69897 33.9375 7.59033 30.1349C5.55347 26.4753 4.37061 22.5499 4.17529 18.3589C4.12378 17.3468 4.42212 16.989 5.43018 16.8051C6.75708 16.5597 8.12524 16.5087 9.45215 16.7029C15.0581 17.5206 19.8311 20.025 23.8323 23.9913C26.116 26.2504 27.844 28.9491 29.6235 31.5864C31.5164 34.3873 33.553 37.0553 36.145 39.2429C37.0605 40.0095 37.791 40.5922 38.4905 41.0215C36.3816 41.2567 32.8638 41.3077 30.4568 39.4065ZM33.0901 22.4886C33.0901 22.0388 33.4502 21.681 33.9026 21.681C34.0056 21.681 34.0981 21.7015 34.1804 21.7322C34.2935 21.7731 34.3965 21.8344 34.4788 21.9264C34.6228 22.0695 34.7051 22.2739 34.7051 22.4886C34.7051 22.9384 34.345 23.2961 33.8923 23.2961C33.4397 23.2961 33.0901 22.9384 33.0901 22.4886ZM41.2676 26.6798C40.7432 26.8944 40.2185 27.0784 39.7144 27.0989C38.9326 27.1398 38.0789 26.8229 37.616 26.4344C36.896 25.8313 36.3816 25.494 36.1658 24.441C36.073 23.9913 36.1245 23.2961 36.2068 22.8975C36.3921 22.0388 36.1863 21.4868 35.5793 20.986C35.0857 20.577 34.4583 20.4646 33.769 20.4646C33.5117 20.4646 33.2751 20.3522 33.1003 20.2601C32.8123 20.1171 32.5757 19.7593 32.802 19.3197C32.874 19.1766 33.2239 18.8291 33.3062 18.7677C34.2422 18.2362 35.3223 18.4099 36.3201 18.8086C37.2458 19.1869 37.9453 19.882 38.9534 20.8633C39.9819 22.0491 40.167 22.3762 40.7534 23.2655C41.2163 23.9607 41.6379 24.6761 41.926 25.494C42.1008 26.0051 41.8745 26.4242 41.2676 26.6798Z”
- “M384 416H128V96H384V416ZM320 160H192V352H320V160Z”
- “M12 0C12 6.627 17.373 12 24 12C17.373 12 12 17.373 12 24C12 17.373 6.627 12 0 12C6.627 12 12 6.627 12 0Z”
- “M4 3h4.2v7.6L15.4 3h5.3l-8.1 8.4L21 21h-5.3l-6.1-7.1-1.4 1.4V21H4V3Z”
- “M3 3h18v8H3V3Zm2 2v4h14V5H5Zm-2 8h18v8H3v-8Zm2 2v4h14v-4H5Zm2-9h2v2H7V6Zm0 10h2v2H7v-2Z”
- “leendeMacBook-Pro”
- “Coding plans”
- “Use a subscription you already pay for”
- “Claude Code”
- “Claude Pro or Max plan”
- “Sign in required”
- “Codex”
- “ChatGPT Plus, Pro or Business plan”
- “Ready”
- “Antigravity”
- “Google AI plan”
- “API keys”
- “Your provider bills you per token”
- “Anthropic”
- “Claude models, direct from Anthropic”
- “Connected”
- “OpenAI”
- “GPT models, direct from OpenAI”
- “Google Gemini”
- “Gemini models from Google AI Studio”
- “OpenRouter”
- “One key for models from many makers”
- “DeepSeek”
- “DeepSeek V4 models at low cost”
- “Kimi”
- “Kimi K3 models from Moonshot AI”
- “Self-hosted”
- “Custom endpoint”
- “Ollama, LM Studio, vLLM, or a company gateway”
- “Anthropic didn’t accept this key”
- “Check that you copied all of it, or create a new one.”
- “Open console”
- “This key has no credit left”
- “The key is valid, but the Anthropic account behind it is out of credit. Add credit, then try again.”
- “Add credit”
- “Anthropic is busy with this key”
- “It is rate-limiting requests right now. Try again in a minute; nothing was saved.”
- “Try again”
- “This key can’t use Claude Sonnet 5.5”
- “Your Anthropic account may need a higher usage tier. Connect anyway and pick another model, or raise your tier.”
- “Pick a model”
- “Claude Sonnet 5.5 answered without calling tools”
- “Bots need tool calls to work. This usually means a proxy in between strips them. Use a direct key or another model.”
- “Couldn’t reach”
- “had no answer within 30 seconds. Check its network, VPN or proxy, then try again.”
- “sk-or-v1-8f2c••••••••••••••••••••91d0”
- “sk-ant-api03-Qm7x••••••••••••••••••••4f2a”
- “Add provider”
- “Connect Anthropic”
- “Anthropic connected”
- “Replace Anthropic key”
- “Disconnect Anthropic?”
- “Status”
- “Working · checked 2 min ago”
- “API key”
- “••••4f2a”
- “Saved on”
- “· encrypted”
- “Sent only to”
- “Used by”
- “Iris, Atlas”
- “Spending”
- “Shown in Anthropic Console”
- “Check usage”
- “qwen2.5-coder:32b”
- “llama3.3:70b”
- “deepseek-r1:32b”
- “Back to Models”
- “Back to providers”
- “Paste the new key. Your current key keeps working until the new one passes.”
- “Paste an API key from your Anthropic Console. Sigo checks it with Anthropic before saving.”
- “New API key”
- “Verifying…”
- “Verify and replace”
- “Verify and connect”
