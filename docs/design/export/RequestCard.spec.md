<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · RequestCard request card (RequestCard)

- Source: [RequestCard.dc.html](../RequestCard.dc.html)
- Source hash: `sha256:36e7dcd1e1ab770f`
- Page title: Component · Request card
- Group: Shared components
- Preview size: 560 × 360
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `platform` | enum | desk / ios / android | "desk" |
| `theme` | enum | dark / light | "dark" |
| `requestMode` | enum | options / longOptions / question / many / several / longList / permission / longPermission / notSent / approval / approval-expired / approval-unavailable | "options" |
| `settled` | boolean | true / false | false |
| `waited` | data | — | — |
| `question` | data | — | — |
| `options` | data | — | — |
| `textScale` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desk, requestMode=options / question / longOptions / many / several / longList / permission / longPermission, settled=false | desktop | partial | 0 |
| platform=desk, requestMode=notSent, settled=false | desktop | partial | 0 |
| platform=desk, requestMode=options, settled=true | desktop | partial | 0 |
| platform=desk, requestMode=approval / approval-expired / approval-unavailable, settled=false | desktop | partial | 1 |
| platform=desk, requestMode=approval, settled=true | desktop | partial | 1 |
| platform=ios, requestMode=options, settled=false | ios | implemented | 0 |
| platform=ios, settled=true, requestMode=options | ios | partial | 0 |
| platform=ios, requestMode=approval / approval-expired / approval-unavailable, settled=false | ios | partial | 1 |
| platform=ios, requestMode=approval, settled=true | ios | partial | 1 |
| platform=android, requestMode=approval / approval-expired / approval-unavailable, settled=false | android | partial | 0 |
| platform=android, requestMode=approval, settled=true | android | partial | 0 |
| platform=ios, requestMode=longOptions / notSent / question, settled=false | ios | partial | 0 |
| platform=android, requestMode=options, settled=false | android | not-started | 0 |
| platform=android, requestMode=longOptions / question / notSent, settled=false | android | not-started | 0 |
| platform=android, requestMode=options, settled=true | android | not-started | 0 |
| platform=ios, requestMode=many / several / longList / permission, settled=false | ios | partial | 0 |
| platform=android, requestMode=many / several / longList / permission, settled=false | android | not-started | 0 |

State screenshots (run `pnpm design:render RequestCard` into `docs/design/export/RequestCard/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desk, requestMode=options, settled=false | dark | `RequestCard/platform-desk__requestMode-options__settled-false.dark.png` |
| platform=desk, requestMode=options, settled=false | light | `RequestCard/platform-desk__requestMode-options__settled-false.light.png` |
| platform=desk, requestMode=question, settled=false | dark | `RequestCard/platform-desk__requestMode-question__settled-false.dark.png` |
| platform=desk, requestMode=question, settled=false | light | `RequestCard/platform-desk__requestMode-question__settled-false.light.png` |
| platform=desk, requestMode=longOptions, settled=false | dark | `RequestCard/platform-desk__requestMode-longOptions__settled-false.dark.png` |
| platform=desk, requestMode=longOptions, settled=false | light | `RequestCard/platform-desk__requestMode-longOptions__settled-false.light.png` |
| platform=desk, requestMode=many, settled=false | dark | `RequestCard/platform-desk__requestMode-many__settled-false.dark.png` |
| platform=desk, requestMode=many, settled=false | light | `RequestCard/platform-desk__requestMode-many__settled-false.light.png` |
| platform=desk, requestMode=several, settled=false | dark | `RequestCard/platform-desk__requestMode-several__settled-false.dark.png` |
| platform=desk, requestMode=several, settled=false | light | `RequestCard/platform-desk__requestMode-several__settled-false.light.png` |
| platform=desk, requestMode=longList, settled=false | dark | `RequestCard/platform-desk__requestMode-longList__settled-false.dark.png` |
| platform=desk, requestMode=longList, settled=false | light | `RequestCard/platform-desk__requestMode-longList__settled-false.light.png` |
| platform=desk, requestMode=permission, settled=false | dark | `RequestCard/platform-desk__requestMode-permission__settled-false.dark.png` |
| platform=desk, requestMode=permission, settled=false | light | `RequestCard/platform-desk__requestMode-permission__settled-false.light.png` |
| platform=desk, requestMode=longPermission, settled=false | dark | `RequestCard/platform-desk__requestMode-longPermission__settled-false.dark.png` |
| platform=desk, requestMode=longPermission, settled=false | light | `RequestCard/platform-desk__requestMode-longPermission__settled-false.light.png` |
| platform=desk, requestMode=notSent, settled=false | dark | `RequestCard/platform-desk__requestMode-notSent__settled-false.dark.png` |
| platform=desk, requestMode=notSent, settled=false | light | `RequestCard/platform-desk__requestMode-notSent__settled-false.light.png` |
| platform=desk, requestMode=options, settled=true | dark | `RequestCard/platform-desk__requestMode-options__settled-true.dark.png` |
| platform=desk, requestMode=options, settled=true | light | `RequestCard/platform-desk__requestMode-options__settled-true.light.png` |
| platform=desk, requestMode=approval, settled=false | dark | `RequestCard/platform-desk__requestMode-approval__settled-false.dark.png` |
| platform=desk, requestMode=approval, settled=false | light | `RequestCard/platform-desk__requestMode-approval__settled-false.light.png` |
| platform=desk, requestMode=approval-expired, settled=false | dark | `RequestCard/platform-desk__requestMode-approval-expired__settled-false.dark.png` |
| platform=desk, requestMode=approval-expired, settled=false | light | `RequestCard/platform-desk__requestMode-approval-expired__settled-false.light.png` |
| platform=desk, requestMode=approval-unavailable, settled=false | dark | `RequestCard/platform-desk__requestMode-approval-unavailable__settled-false.dark.png` |
| platform=desk, requestMode=approval-unavailable, settled=false | light | `RequestCard/platform-desk__requestMode-approval-unavailable__settled-false.light.png` |
| platform=desk, requestMode=approval, settled=true | dark | `RequestCard/platform-desk__requestMode-approval__settled-true.dark.png` |
| platform=desk, requestMode=approval, settled=true | light | `RequestCard/platform-desk__requestMode-approval__settled-true.light.png` |
| platform=ios, requestMode=options, settled=false | dark | `RequestCard/platform-ios__requestMode-options__settled-false.dark.png` |
| platform=ios, requestMode=options, settled=false | light | `RequestCard/platform-ios__requestMode-options__settled-false.light.png` |
| platform=ios, requestMode=options, settled=true | dark | `RequestCard/platform-ios__requestMode-options__settled-true.dark.png` |
| platform=ios, requestMode=options, settled=true | light | `RequestCard/platform-ios__requestMode-options__settled-true.light.png` |
| platform=ios, requestMode=approval, settled=false | dark | `RequestCard/platform-ios__requestMode-approval__settled-false.dark.png` |
| platform=ios, requestMode=approval, settled=false | light | `RequestCard/platform-ios__requestMode-approval__settled-false.light.png` |
| platform=ios, requestMode=approval-expired, settled=false | dark | `RequestCard/platform-ios__requestMode-approval-expired__settled-false.dark.png` |
| platform=ios, requestMode=approval-expired, settled=false | light | `RequestCard/platform-ios__requestMode-approval-expired__settled-false.light.png` |
| platform=ios, requestMode=approval-unavailable, settled=false | dark | `RequestCard/platform-ios__requestMode-approval-unavailable__settled-false.dark.png` |
| platform=ios, requestMode=approval-unavailable, settled=false | light | `RequestCard/platform-ios__requestMode-approval-unavailable__settled-false.light.png` |
| platform=ios, requestMode=approval, settled=true | dark | `RequestCard/platform-ios__requestMode-approval__settled-true.dark.png` |
| platform=ios, requestMode=approval, settled=true | light | `RequestCard/platform-ios__requestMode-approval__settled-true.light.png` |
| platform=android, requestMode=approval, settled=false | dark | `RequestCard/platform-android__requestMode-approval__settled-false.dark.png` |
| platform=android, requestMode=approval, settled=false | light | `RequestCard/platform-android__requestMode-approval__settled-false.light.png` |
| platform=android, requestMode=approval-expired, settled=false | dark | `RequestCard/platform-android__requestMode-approval-expired__settled-false.dark.png` |
| platform=android, requestMode=approval-expired, settled=false | light | `RequestCard/platform-android__requestMode-approval-expired__settled-false.light.png` |
| platform=android, requestMode=approval-unavailable, settled=false | dark | `RequestCard/platform-android__requestMode-approval-unavailable__settled-false.dark.png` |
| platform=android, requestMode=approval-unavailable, settled=false | light | `RequestCard/platform-android__requestMode-approval-unavailable__settled-false.light.png` |
| platform=android, requestMode=approval, settled=true | dark | `RequestCard/platform-android__requestMode-approval__settled-true.dark.png` |
| platform=android, requestMode=approval, settled=true | light | `RequestCard/platform-android__requestMode-approval__settled-true.light.png` |
| platform=ios, requestMode=longOptions, settled=false | dark | `RequestCard/platform-ios__requestMode-longOptions__settled-false.dark.png` |
| platform=ios, requestMode=longOptions, settled=false | light | `RequestCard/platform-ios__requestMode-longOptions__settled-false.light.png` |
| platform=ios, requestMode=notSent, settled=false | dark | `RequestCard/platform-ios__requestMode-notSent__settled-false.dark.png` |
| platform=ios, requestMode=notSent, settled=false | light | `RequestCard/platform-ios__requestMode-notSent__settled-false.light.png` |
| platform=ios, requestMode=question, settled=false | dark | `RequestCard/platform-ios__requestMode-question__settled-false.dark.png` |
| platform=ios, requestMode=question, settled=false | light | `RequestCard/platform-ios__requestMode-question__settled-false.light.png` |
| platform=android, requestMode=options, settled=false | dark | `RequestCard/platform-android__requestMode-options__settled-false.dark.png` |
| platform=android, requestMode=options, settled=false | light | `RequestCard/platform-android__requestMode-options__settled-false.light.png` |
| platform=android, requestMode=longOptions, settled=false | dark | `RequestCard/platform-android__requestMode-longOptions__settled-false.dark.png` |
| platform=android, requestMode=longOptions, settled=false | light | `RequestCard/platform-android__requestMode-longOptions__settled-false.light.png` |
| platform=android, requestMode=question, settled=false | dark | `RequestCard/platform-android__requestMode-question__settled-false.dark.png` |
| platform=android, requestMode=question, settled=false | light | `RequestCard/platform-android__requestMode-question__settled-false.light.png` |
| platform=android, requestMode=notSent, settled=false | dark | `RequestCard/platform-android__requestMode-notSent__settled-false.dark.png` |
| platform=android, requestMode=notSent, settled=false | light | `RequestCard/platform-android__requestMode-notSent__settled-false.light.png` |
| platform=android, requestMode=options, settled=true | dark | `RequestCard/platform-android__requestMode-options__settled-true.dark.png` |
| platform=android, requestMode=options, settled=true | light | `RequestCard/platform-android__requestMode-options__settled-true.light.png` |
| platform=ios, requestMode=many, settled=false | dark | `RequestCard/platform-ios__requestMode-many__settled-false.dark.png` |
| platform=ios, requestMode=many, settled=false | light | `RequestCard/platform-ios__requestMode-many__settled-false.light.png` |
| platform=ios, requestMode=several, settled=false | dark | `RequestCard/platform-ios__requestMode-several__settled-false.dark.png` |
| platform=ios, requestMode=several, settled=false | light | `RequestCard/platform-ios__requestMode-several__settled-false.light.png` |
| platform=ios, requestMode=longList, settled=false | dark | `RequestCard/platform-ios__requestMode-longList__settled-false.dark.png` |
| platform=ios, requestMode=longList, settled=false | light | `RequestCard/platform-ios__requestMode-longList__settled-false.light.png` |
| platform=ios, requestMode=permission, settled=false | dark | `RequestCard/platform-ios__requestMode-permission__settled-false.dark.png` |
| platform=ios, requestMode=permission, settled=false | light | `RequestCard/platform-ios__requestMode-permission__settled-false.light.png` |
| platform=android, requestMode=many, settled=false | dark | `RequestCard/platform-android__requestMode-many__settled-false.dark.png` |
| platform=android, requestMode=many, settled=false | light | `RequestCard/platform-android__requestMode-many__settled-false.light.png` |
| platform=android, requestMode=several, settled=false | dark | `RequestCard/platform-android__requestMode-several__settled-false.dark.png` |
| platform=android, requestMode=several, settled=false | light | `RequestCard/platform-android__requestMode-several__settled-false.light.png` |
| platform=android, requestMode=longList, settled=false | dark | `RequestCard/platform-android__requestMode-longList__settled-false.dark.png` |
| platform=android, requestMode=longList, settled=false | light | `RequestCard/platform-android__requestMode-longList__settled-false.light.png` |
| platform=android, requestMode=permission, settled=false | dark | `RequestCard/platform-android__requestMode-permission__settled-false.dark.png` |
| platform=android, requestMode=permission, settled=false | light | `RequestCard/platform-android__requestMode-permission__settled-false.light.png` |

## Shared components

Does not reference shared components.

## Token

`--danger`, `--elevation-composer`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line-control`, `--line-hair`, `--radius-capsule`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--surface-card`, `--surface-float`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“{{label}}”
  - if `{{approval}}`
    - p “Restart Sigo on Mac mini?”
    - p “Claude Code asks for this in SIGO-13 wrap-up on MacBook Pro.”
    - if `{{approvalOpen}}`
      - div role=“group” aria-label=“Approval”
        - button type=“button” “Approve”
        - button type=“button” “Decline”
    - if `{{approvalNote}}`
      - p role=“status” “{{approvalNote}}”
  - if `{{answered}}`
    - p “{{question}}”
    - p role=“status”
      - “{{answeredOn}}”
      - “{{answer}}”
  - if `{{open}}`
    - if `{{hasWait}}`
      - p “{{waited}}”
    - if `{{step}}`
      - button aria-label=“{{stepLabel}}” type=“button”
        - svg
        - “{{step}}”
    - p “{{question}}”
    - if `{{about}}`
      - p “{{about}}”
    - if `{{command}}`
      - pre aria-label=“Will run” “{{command}}”
    - if `{{problem}}`
      - p role=“status” “{{problem}}”
    - div role=“group” aria-label=“Options”
      - each `{{rows}}` as `o`
        - button role=“{{optionRole}}” aria-label=“{{o.label}}” aria-checked=“{{o.checked}}” type=“button”
          - if `{{o.line}}`
          - if `{{numbered}}` “{{o.key}}”
          - if `{{picksMany}}`
            - if `{{o.on}}`
              - svg
          - “{{o.text}}”
          - if `{{o.description}}` “{{o.description}}”

## Copy

### Template

- “Restart Sigo on Mac mini?”
- “Claude Code asks for this in SIGO-13 wrap-up on MacBook Pro.”
- “Approval”
- “Approve”
- “Decline”
- “Will run”
- “Options”

### Script (default data and state-switched copy)

- “ssh -o BatchMode=yes -o ConnectTimeout=8 deploy@example.com 'hostname; date -Is; docker ps --filter name=app --format "{{.ID}} {{.Image}} {{.Status}} {{.Names}}"; docker compose version; df -h / /var/lib/docker'”
- “Watching a terminal”
- “Taking control of it”
- “Typing with the keyboard on the screen”
- “Android emulator”
- “Pixel over USB”
- “Change the app to match the keymap, as the docs say”
- “Change the keymap to match the app, because people already use it”
- “English”
- “German”
- “French”
- “Spanish”
- “Italian”
- “Portuguese”
- “Dutch”
- “Polish”
- “Turkish”
- “Arabic”
- “Japanese”
- “Korean”
- “Thai”
- “Vietnamese”
- “Yes”
- “Yes, and do not ask again for gh pr merge”
- “No”
- “Yes, proceed”
- “Yes, and don't ask again for commands that start like this one”
- “No, and tell Codex what to do differently”
- “Mark as unverified”
- “Wait for Android”
- “The Android checks stay open. The ticket moves to done now.”
- “The ticket stays in review until Android is tested on a device.”
- “Starts at once. The keyboard is not the one of a phone.”
- “Needs the phone on the cable. Shows what people get.”
- “, key”
- “This request is too old now. Nothing was restarted. The agent can ask again.”
- “Mac mini no longer has this request. Nothing was restarted. The agent can ask again.”
- “Approved on”
- “MacBook Pro”
- “Two shortcuts differ from the keymap. Which one is right?”
- “Which Android checks should I run first?”
- “Which phone should I use?”
- “Which language should I check first?”
- “Allow this command?”
- “Would you like to run the following command?”
- “Mark the Android items as unverified and move on to done?”
- “You can choose more than one.”
- “Allow a read-only check of the containers and the free disk space on the server?”
- “Merge the pull request of SIGO-13”
- “gh pr merge 45 --squash --delete-branch”
- “Question 2 of 2”
- “Question 2 of 2. Back to question 1”
- “Not sent. MacBook Pro did not reply.”
- “Answered on”
- “Approval”
- “Answered”
- “Waiting for reply”
