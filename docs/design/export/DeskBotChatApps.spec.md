<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Bot settings · Chat apps (DeskBotChatApps)

- Source: [DeskBotChatApps.dc.html](../DeskBotChatApps.dc.html)
- Source hash: `sha256:0ce5da5cb3d60685`
- Page title: Desktop · Bot settings · Chat apps
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | connected / empty / choose / token / checking / invalid / replace / offlineToken / pair / expired / paired / waiting / connecting / slow / unpaired / needed / rejected / webhook / useHere / polling / offline / access / canRead / answerOnly / model / remove / removed / long | "connected" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=connected / empty / choose / token / checking / invalid / replace / offlineToken / pair / expired / paired / waiting | desktop | not-started | 0 |
| view=connecting / slow / unpaired / needed / rejected / webhook / useHere / polling / offline | desktop | not-started | 0 |
| view=access / canRead / answerOnly / model / remove / removed / long | desktop | not-started | 0 |

State screenshots (run `pnpm design:render DeskBotChatApps` into `docs/design/export/DeskBotChatApps/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=connected | dark | `DeskBotChatApps/view-connected.dark.png` |
| view=connected | light | `DeskBotChatApps/view-connected.light.png` |
| view=empty | dark | `DeskBotChatApps/view-empty.dark.png` |
| view=empty | light | `DeskBotChatApps/view-empty.light.png` |
| view=choose | dark | `DeskBotChatApps/view-choose.dark.png` |
| view=choose | light | `DeskBotChatApps/view-choose.light.png` |
| view=token | dark | `DeskBotChatApps/view-token.dark.png` |
| view=token | light | `DeskBotChatApps/view-token.light.png` |
| view=checking | dark | `DeskBotChatApps/view-checking.dark.png` |
| view=checking | light | `DeskBotChatApps/view-checking.light.png` |
| view=invalid | dark | `DeskBotChatApps/view-invalid.dark.png` |
| view=invalid | light | `DeskBotChatApps/view-invalid.light.png` |
| view=replace | dark | `DeskBotChatApps/view-replace.dark.png` |
| view=replace | light | `DeskBotChatApps/view-replace.light.png` |
| view=offlineToken | dark | `DeskBotChatApps/view-offlineToken.dark.png` |
| view=offlineToken | light | `DeskBotChatApps/view-offlineToken.light.png` |
| view=pair | dark | `DeskBotChatApps/view-pair.dark.png` |
| view=pair | light | `DeskBotChatApps/view-pair.light.png` |
| view=expired | dark | `DeskBotChatApps/view-expired.dark.png` |
| view=expired | light | `DeskBotChatApps/view-expired.light.png` |
| view=paired | dark | `DeskBotChatApps/view-paired.dark.png` |
| view=paired | light | `DeskBotChatApps/view-paired.light.png` |
| view=waiting | dark | `DeskBotChatApps/view-waiting.dark.png` |
| view=waiting | light | `DeskBotChatApps/view-waiting.light.png` |
| view=connecting | dark | `DeskBotChatApps/view-connecting.dark.png` |
| view=connecting | light | `DeskBotChatApps/view-connecting.light.png` |
| view=slow | dark | `DeskBotChatApps/view-slow.dark.png` |
| view=slow | light | `DeskBotChatApps/view-slow.light.png` |
| view=unpaired | dark | `DeskBotChatApps/view-unpaired.dark.png` |
| view=unpaired | light | `DeskBotChatApps/view-unpaired.light.png` |
| view=needed | dark | `DeskBotChatApps/view-needed.dark.png` |
| view=needed | light | `DeskBotChatApps/view-needed.light.png` |
| view=rejected | dark | `DeskBotChatApps/view-rejected.dark.png` |
| view=rejected | light | `DeskBotChatApps/view-rejected.light.png` |
| view=webhook | dark | `DeskBotChatApps/view-webhook.dark.png` |
| view=webhook | light | `DeskBotChatApps/view-webhook.light.png` |
| view=useHere | dark | `DeskBotChatApps/view-useHere.dark.png` |
| view=useHere | light | `DeskBotChatApps/view-useHere.light.png` |
| view=polling | dark | `DeskBotChatApps/view-polling.dark.png` |
| view=polling | light | `DeskBotChatApps/view-polling.light.png` |
| view=offline | dark | `DeskBotChatApps/view-offline.dark.png` |
| view=offline | light | `DeskBotChatApps/view-offline.light.png` |
| view=access | dark | `DeskBotChatApps/view-access.dark.png` |
| view=access | light | `DeskBotChatApps/view-access.light.png` |
| view=canRead | dark | `DeskBotChatApps/view-canRead.dark.png` |
| view=canRead | light | `DeskBotChatApps/view-canRead.light.png` |
| view=answerOnly | dark | `DeskBotChatApps/view-answerOnly.dark.png` |
| view=answerOnly | light | `DeskBotChatApps/view-answerOnly.light.png` |
| view=model | dark | `DeskBotChatApps/view-model.dark.png` |
| view=model | light | `DeskBotChatApps/view-model.light.png` |
| view=remove | dark | `DeskBotChatApps/view-remove.dark.png` |
| view=remove | light | `DeskBotChatApps/view-remove.light.png` |
| view=removed | dark | `DeskBotChatApps/view-removed.dark.png` |
| view=removed | light | `DeskBotChatApps/view-removed.light.png` |
| view=long | dark | `DeskBotChatApps/view-long.dark.png` |
| view=long | light | `DeskBotChatApps/view-long.light.png` |

## Shared components

- **DeskBotChat** (theme={{theme}}, platform={{platform}}, state={{chat}}, panel=settings)
- **IOSBotChat** (theme={{theme}}, platform={{platform}}, state={{chat}}, bot=iris)

## Token

`--danger`, `--elevation-modal`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--font-sans`, `--line`, `--line-focus`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--status-done`, `--surface-card`, `--surface-float`, `--surface-group`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{desk}}`
  - component **DeskBotChat**
- if `{{phone}}`
  - component **IOSBotChat**
- if `{{settings}}`
  - section aria-label=“Chat apps”
    - if `{{phone}}`
      - header
        - h1 “Chat apps”
        - button aria-label=“Close” type=“button”
          - svg
      - p “Iris on MacBook Pro”
    - if `{{desk}}`
      - section aria-label=“Connectors”
        - h2 “Connectors”
        - “GitHub”
        - “Read and write”
    - section aria-label=“Apps for Iris”
      - if `{{desk}}`
        - h2 “Chat apps”
      - ul
        - if `{{account}}`
          - li
            - svg
            - “Telegram”
            - “@iris_example_bot”
            - span role=“status”
              - if `{{online}}`
              - “{{status}}”
            - if `{{help}}`
              - p “{{help}}”
              - if `{{action}}`
                - button type=“button” “{{action}}”
          - if `{{groups}}`
            - li
              - h2 “Allowed groups”
              - ul
                - each `{{groups}}` as `g`
                  - li
                    - “{{g.name}}”
                    - button aria-label=“{{g.name}} access, {{g.access}}” type=“button”
                      - “{{g.access}}”
                      - svg
                    - if `{{g.model}}`
                      - p “Iris cannot use this model in groups.”
                      - button type=“button” “Change model”
          - li
            - button type=“button” “Remove...”
        - if `{{empty}}`
          - li
            - “No chat apps yet”
            - button type=“button” “Add chat app”
      - if `{{note}}`
        - p role=“status” “{{note}}”
    - if `{{desk}}`
      - section
        - h2 “Computer”
        - “Works on”
        - “MacBook Pro”
- if `{{dialog}}`
  - if `{{desk}}`
  - section role=“dialog” aria-modal=“true”
    - if `{{phone}}`
    - h1 “{{title}}”
    - p “{{lead}}”
    - if `{{token}}`
      - if `{{guide}}`
        - a “Open BotFather”
      - label “Bot token”
      - input type=“password” placeholder=“Paste the token”
      - if `{{phone}}`
        - button type=“button” “Paste”
      - p “{{tokenHelp}}”
      - p “The token stays on MacBook Pro.”
      - p “Telegram keeps your messages, even after you remove it from Sigo. They are not end-to-end encrypted.”
      - p “Anyone with your Telegram account can speak to Iris as you, read what Iris can read and start work in a new Worktree.”
    - if `{{pair}}`
      - svg role=“img” aria-label=“Sample pairing code for @iris_example_bot”
      - p “Scan on another device or open Telegram here. The link works once, for 10 minutes.”
    - if `{{choices}}`
      - div role=“radiogroup” aria-label=“Group access”
        - each `{{choices}}` as `c`
          - button role=“radio” aria-checked=“{{c.checked}}” type=“button”
            - “{{c.name}}”
            - “{{c.detail}}”
            - if `{{c.selected}}`
              - svg
    - button type=“button” “Cancel”
    - button type=“button”
      - “{{confirm}}”
      - if `{{shortcut}}`
        - kbd “⌘⏎”

## Copy

### Template

- “Chat apps”
- “Close”
- “Iris on MacBook Pro”
- “Connectors”
- “GitHub”
- “Read and write”
- “Apps for Iris”
- “Telegram”
- “@iris_example_bot”
- “Allowed groups”
- “{{g.name}} access, {{g.access}}”
- “Iris cannot use this model in groups.”
- “Change model”
- “Remove...”
- “No chat apps yet”
- “Add chat app”
- “Computer”
- “Works on”
- “MacBook Pro”
- “Open BotFather”
- “Bot token”
- “Paste the token”
- “Paste”
- “The token stays on MacBook Pro.”
- “Telegram keeps your messages, even after you remove it from Sigo. They are not end-to-end encrypted.”
- “Anyone with your Telegram account can speak to Iris as you, read what Iris can read and start work in a new Worktree.”
- “Sample pairing code for @iris_example_bot”
- “Scan on another device or open Telegram here. The link works once, for 10 minutes.”
- “Group access”
- “Cancel”
- “⌘⏎”

### Script (default data and state-switched copy)

- “Connecting”
- “Iris will reconnect to Telegram automatically.”
- “Still waiting for Telegram. Check the connection on MacBook Pro.”
- “Not paired yet”
- “Press Start in your private chat with @iris_example_bot.”
- “Open in Telegram”
- “Token needed”
- “Computer offline”
- “Iris moved to MacBook Pro. Enter your token here to keep your groups and conversations.”
- “Enter token”
- “Token rejected”
- “Telegram rejected the token. Get a new one from BotFather.”
- “Used elsewhere”
- “A webhook receives these messages. Use here removes it and sends new messages to Iris.”
- “Use here”
- “Another program is fetching messages. Stop it and Iris will reconnect. Or get a new token from BotFather.”
- “Wake MacBook Pro or turn it on, then try again.”
- “Try again”
- “Connected”
- “Can read”
- “Answer only”
- “Payments”
- “Payments and checkout support for the international release”
- “Release”
- “Paired. Send Iris a message in Telegram.”
- “Iris no longer answers on Telegram. You can still read the conversations in Bot home.”
- “Iris can now look things up for #eng. Everyone there sees its answers.”
- “Iris can no longer look things up for Payments.”
- “Add chat app”
- “Where do you want to talk to Iris?”
- “Telegram”
- “Connect Telegram”
- “Open BotFather in Telegram. Send /newbot and follow the steps to get a token.”
- “Check token”
- “Telegram is checking the token for Iris.”
- “Checking...”
- “Get a new token for @iris_example_bot from BotFather.”
- “Waiting for Telegram”
- “Press Start in your private chat with @iris_example_bot. Sigo will go on by itself.”
- “Pair with Iris for Payments”
- “Press Start in your private chat with @iris_example_bot to pair Telegram with Iris.”
- “Pairing link expired”
- “Get a new link and press Start in your private chat with @iris_example_bot.”
- “Get a new link”
- “Use Telegram here?”
- “This removes the webhook for @iris_example_bot. The other app will stop receiving messages.”
- “Access for #eng”
- “Everyone in the group sees what Iris shares. Only you can start a proposed Task in Sigo.”
- “Allow reads”
- “Remove Telegram?”
- “Iris stops answering @iris_example_bot immediately. Outside conversations end. You can still read them in Bot home, and Telegram keeps your messages.”
- “Remove”
- “Iris answers from the messages addressed to it.”
- “Iris can use all its read permissions for the group. Its memory stays private.”
- “M”
- “h1v1h-1Z”
- “Telegram rejected this token. Paste a new one from BotFather.”
- “Paste the token for your Telegram bot.”
