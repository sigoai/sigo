<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Bot settings · Chat apps (DeskBotChatApps)

- Source: [DeskBotChatApps.dc.html](../DeskBotChatApps.dc.html)
- Source hash: `sha256:456da7846546dd42`
- Page title: Desktop · Bot settings · Chat apps
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | connected / empty / choose / token / checking / invalid / replace / offlineToken / pair / expired / paired / waiting / connecting / slow / unpaired / needed / rejected / webhook / useHere / polling / offline / access / canRead / answerOnly / model / remove / removed / long / larkCreate / larkCopied / larkChecking / larkRefused / larkUnreachable / larkFinish / larkMissing / larkUnread / larkPermissions / larkAdmin / larkReady / larkPair / larkPaired / lark / larkUnfinished / larkWaiting / larkUnpaired / larkConnecting / larkSlow / larkNeeded / larkReplace / larkRejected / larkDisabled / larkMention / larkOffline / larkAccess / larkRemove / larkRemoved | "connected" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=connected / empty / choose / token / checking / invalid / replace / offlineToken / pair / expired / paired / waiting | desktop | not-started | 2 |
| view=connecting / slow / unpaired / needed / rejected / webhook / useHere / polling / offline | desktop | not-started | 0 |
| view=access / canRead / answerOnly / model / remove / removed / long | desktop | not-started | 2 |
| view=larkCreate / larkCopied / larkChecking / larkRefused / larkUnreachable / larkFinish / larkMissing / larkUnread / larkPermissions / larkAdmin / larkReady / larkPair / larkPaired | desktop | not-started | 0 |
| view=lark / larkUnfinished / larkWaiting / larkUnpaired / larkConnecting / larkSlow / larkNeeded / larkReplace / larkRejected / larkDisabled / larkMention / larkOffline / larkAccess / larkRemove / larkRemoved | desktop | not-started | 0 |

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
| view=larkCreate | dark | `DeskBotChatApps/view-larkCreate.dark.png` |
| view=larkCreate | light | `DeskBotChatApps/view-larkCreate.light.png` |
| view=larkCopied | dark | `DeskBotChatApps/view-larkCopied.dark.png` |
| view=larkCopied | light | `DeskBotChatApps/view-larkCopied.light.png` |
| view=larkChecking | dark | `DeskBotChatApps/view-larkChecking.dark.png` |
| view=larkChecking | light | `DeskBotChatApps/view-larkChecking.light.png` |
| view=larkRefused | dark | `DeskBotChatApps/view-larkRefused.dark.png` |
| view=larkRefused | light | `DeskBotChatApps/view-larkRefused.light.png` |
| view=larkUnreachable | dark | `DeskBotChatApps/view-larkUnreachable.dark.png` |
| view=larkUnreachable | light | `DeskBotChatApps/view-larkUnreachable.light.png` |
| view=larkFinish | dark | `DeskBotChatApps/view-larkFinish.dark.png` |
| view=larkFinish | light | `DeskBotChatApps/view-larkFinish.light.png` |
| view=larkMissing | dark | `DeskBotChatApps/view-larkMissing.dark.png` |
| view=larkMissing | light | `DeskBotChatApps/view-larkMissing.light.png` |
| view=larkUnread | dark | `DeskBotChatApps/view-larkUnread.dark.png` |
| view=larkUnread | light | `DeskBotChatApps/view-larkUnread.light.png` |
| view=larkPermissions | dark | `DeskBotChatApps/view-larkPermissions.dark.png` |
| view=larkPermissions | light | `DeskBotChatApps/view-larkPermissions.light.png` |
| view=larkAdmin | dark | `DeskBotChatApps/view-larkAdmin.dark.png` |
| view=larkAdmin | light | `DeskBotChatApps/view-larkAdmin.light.png` |
| view=larkReady | dark | `DeskBotChatApps/view-larkReady.dark.png` |
| view=larkReady | light | `DeskBotChatApps/view-larkReady.light.png` |
| view=larkPair | dark | `DeskBotChatApps/view-larkPair.dark.png` |
| view=larkPair | light | `DeskBotChatApps/view-larkPair.light.png` |
| view=larkPaired | dark | `DeskBotChatApps/view-larkPaired.dark.png` |
| view=larkPaired | light | `DeskBotChatApps/view-larkPaired.light.png` |
| view=lark | dark | `DeskBotChatApps/view-lark.dark.png` |
| view=lark | light | `DeskBotChatApps/view-lark.light.png` |
| view=larkUnfinished | dark | `DeskBotChatApps/view-larkUnfinished.dark.png` |
| view=larkUnfinished | light | `DeskBotChatApps/view-larkUnfinished.light.png` |
| view=larkWaiting | dark | `DeskBotChatApps/view-larkWaiting.dark.png` |
| view=larkWaiting | light | `DeskBotChatApps/view-larkWaiting.light.png` |
| view=larkUnpaired | dark | `DeskBotChatApps/view-larkUnpaired.dark.png` |
| view=larkUnpaired | light | `DeskBotChatApps/view-larkUnpaired.light.png` |
| view=larkConnecting | dark | `DeskBotChatApps/view-larkConnecting.dark.png` |
| view=larkConnecting | light | `DeskBotChatApps/view-larkConnecting.light.png` |
| view=larkSlow | dark | `DeskBotChatApps/view-larkSlow.dark.png` |
| view=larkSlow | light | `DeskBotChatApps/view-larkSlow.light.png` |
| view=larkNeeded | dark | `DeskBotChatApps/view-larkNeeded.dark.png` |
| view=larkNeeded | light | `DeskBotChatApps/view-larkNeeded.light.png` |
| view=larkReplace | dark | `DeskBotChatApps/view-larkReplace.dark.png` |
| view=larkReplace | light | `DeskBotChatApps/view-larkReplace.light.png` |
| view=larkRejected | dark | `DeskBotChatApps/view-larkRejected.dark.png` |
| view=larkRejected | light | `DeskBotChatApps/view-larkRejected.light.png` |
| view=larkDisabled | dark | `DeskBotChatApps/view-larkDisabled.dark.png` |
| view=larkDisabled | light | `DeskBotChatApps/view-larkDisabled.light.png` |
| view=larkMention | dark | `DeskBotChatApps/view-larkMention.dark.png` |
| view=larkMention | light | `DeskBotChatApps/view-larkMention.light.png` |
| view=larkOffline | dark | `DeskBotChatApps/view-larkOffline.dark.png` |
| view=larkOffline | light | `DeskBotChatApps/view-larkOffline.light.png` |
| view=larkAccess | dark | `DeskBotChatApps/view-larkAccess.dark.png` |
| view=larkAccess | light | `DeskBotChatApps/view-larkAccess.light.png` |
| view=larkRemove | dark | `DeskBotChatApps/view-larkRemove.dark.png` |
| view=larkRemove | light | `DeskBotChatApps/view-larkRemove.light.png` |
| view=larkRemoved | dark | `DeskBotChatApps/view-larkRemoved.dark.png` |
| view=larkRemoved | light | `DeskBotChatApps/view-larkRemoved.light.png` |

## Shared components

- **DeskBotChat** (theme={{theme}}, platform={{platform}}, state={{chat}}, panel=settings)
- **IOSBotChat** (theme={{theme}}, platform={{platform}}, state={{chat}}, bot=iris)

## Token

`--danger`, `--elevation-modal`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--font-mono`, `--font-sans`, `--line`, `--line-focus`, `--line-hair`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-done`, `--surface-card`, `--surface-float`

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
        - button aria-label=“Back to Settings” type=“button”
          - svg
        - h1 “Chat apps”
        - button aria-label=“Close” type=“button”
          - svg
    - if `{{desk}}`
      - header
        - button aria-label=“Back to Settings” type=“button”
          - svg
        - h1 “Chat apps”
        - button aria-label=“Close” type=“button”
          - svg
    - section aria-label=“Apps for Iris”
      - if `{{empty}}`
        - ul
          - li
            - “No chat apps yet”
            - button type=“button” “Add chat app”
      - each `{{accounts}}` as `a`
        - ul
          - li
            - if `{{a.telegram}}`
              - svg
            - if `{{a.lark}}`
              - svg
            - “{{a.app}}”
            - “{{a.name}}”
            - span role=“status”
              - if `{{a.online}}`
              - “{{a.status}}”
            - if `{{a.help}}`
              - p “{{a.help}}”
              - if `{{a.action}}`
                - button type=“button” “{{a.action}}”
        - if `{{a.note}}`
          - p role=“status” “{{a.note}}”
        - if `{{a.groups}}`
          - section aria-label=“Allowed groups in {{a.app}}”
            - h2 “Allowed groups”
            - if `{{a.mention}}`
              - p “Every message to Iris needs a mention, also in a thread it is in. To go on there without one, Lark has to allow im:message.group_msg.”
              - button type=“button” “Allow in Lark”
            - ul
              - each `{{a.groups}}` as `g`
                - li
                  - “{{g.name}}”
                  - button aria-label=“{{g.name}} access, {{g.access}}” type=“button”
                    - “{{g.access}}”
                    - svg
                  - if `{{g.model}}`
                    - p “Iris cannot use this model in groups.”
                    - button type=“button” “Change model”
        - button type=“button” “Remove {{a.app}}...”
      - if `{{talks}}`
        - “Outside conversations”
        - “{{talks}}”
        - svg
      - if `{{more}}`
        - button type=“button” “{{more}}”
      - if `{{note}}`
        - p role=“status” “{{note}}”
- if `{{dialog}}`
  - if `{{desk}}`
  - section role=“dialog” aria-modal=“true”
    - if `{{phone}}`
      - header
        - button aria-label=“Back to Settings” type=“button”
          - svg
        - “Chat apps”
        - button aria-label=“Close” type=“button”
          - svg
    - h1 “{{title}}”
    - if `{{lead}}`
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
    - if `{{apps}}`
      - each `{{apps}}` as `c`
        - button type=“button”
          - if `{{c.telegram}}`
            - svg
          - if `{{c.lark}}`
            - svg
          - “{{c.name}}”
          - “{{c.detail}}”
          - svg
    - if `{{steps}}`
      - ol
        - each `{{steps}}` as `s`
          - li
            - if `{{s.passed}}`
              - svg role=“img” aria-label=“Passed, not checked”
            - if `{{s.done}}`
              - svg
            - “{{s.no}}”
            - h2
              - “{{s.name}}”
              - “{{s.note}}”
              - if `{{s.passed}}`
                - button aria-label=“Show Finish in Lark” type=“button” “Show”
            - if `{{s.create}}`
              - a “Open Lark Developer Console”
              - p
                - “Create a custom app, turn on”
                - “Bot”
                - “in Add Features, and import these in Permissions & Scopes:”
              - button type=“button”
                - if `{{copied}}`
                  - svg
                - if `{{uncopied}}`
                  - svg
                - “{{copyLabel}}”
              - p “Lark sends MacBook Pro all messages of Iris’s groups. Sigo discards what is neither for Iris nor in its threads.”
            - if `{{s.connect}}`
              - label “App ID”
              - input type=“text” placeholder=“cli_...”
              - if `{{phone}}`
                - button type=“button” “Paste”
              - label “App Secret”
              - input type=“password” placeholder=“Paste the App Secret”
              - if `{{phone}}`
                - button type=“button” “Paste”
              - p “{{secretHelp}}”
            - if `{{s.cannot}}`
              - p role=“status” “{{s.cannot}}”
            - if `{{s.tasks}}`
              - ul
                - each `{{s.tasks}}` as `t`
                  - li
                    - if `{{t.ok}}`
                      - svg role=“img” aria-label=“Checked”
                    - if `{{t.open}}`
                      - svg role=“img” aria-label=“Not done yet”
                    - if `{{t.unseen}}`
                      - svg role=“img” aria-label=“Sigo cannot check this”
                    - “{{t.name}}”
                    - if `{{t.names}}`
                      - each `{{t.names}}` as `n`
                        - button aria-label=“Copy {{n}}” type=“button”
                          - “{{n}}”
                          - svg
                    - p “{{t.detail}}”
                    - a aria-label=“Open in Lark: {{t.name}}” “Open”
            - if `{{s.pair}}`
              - p “Send this code to Iris in Lark. Whoever sends it first becomes its owner there.”
              - p
                - “482 719”
                - button aria-label=“Copy the code” type=“button”
                  - svg
              - p “Open in Lark copies it too. It changes after 10 minutes.”
              - svg role=“img” aria-label=“Sample QR code that opens the chat with Iris in Lark”
              - p “{{scan}}”
      - if `{{terms}}`
        - p “{{terms}}”
    - if `{{replace}}`
      - label “App Secret”
      - input type=“password” placeholder=“Paste the App Secret”
      - if `{{phone}}`
        - button type=“button” “Paste”
      - p “It stays on MacBook Pro. You stay paired.”
    - if `{{failure}}`
      - p role=“alert” “{{failure}}”
    - if `{{choices}}`
      - div role=“radiogroup” aria-label=“Group access”
        - each `{{choices}}` as `c`
          - button role=“radio” aria-checked=“{{c.checked}}” type=“button”
            - “{{c.name}}”
            - “{{c.detail}}”
            - if `{{c.selected}}`
              - svg
    - if `{{progress}}`
      - span role=“status” “{{progress}}”
    - if `{{leave}}`
      - button type=“button” “{{leave}}”
    - if `{{confirm}}`
      - button type=“button”
        - “{{confirm}}”
        - if `{{shortcut}}`
          - kbd “⌘⏎”

## Copy

### Template

- “Chat apps”
- “Back to Settings”
- “Close”
- “Apps for Iris”
- “No chat apps yet”
- “Add chat app”
- “Allowed groups in {{a.app}}”
- “Allowed groups”
- “Every message to Iris needs a mention, also in a thread it is in. To go on there without one, Lark has to allow im:message.group_msg.”
- “Allow in Lark”
- “{{g.name}} access, {{g.access}}”
- “Iris cannot use this model in groups.”
- “Change model”
- “Remove {{a.app}}...”
- “Outside conversations”
- “Open BotFather”
- “Bot token”
- “Paste the token”
- “Paste”
- “The token stays on MacBook Pro.”
- “Telegram keeps your messages, even after you remove it from Sigo. They are not end-to-end encrypted.”
- “Anyone with your Telegram account can speak to Iris as you, read what Iris can read and start work in a new Worktree.”
- “Sample pairing code for @iris_example_bot”
- “Scan on another device or open Telegram here. The link works once, for 10 minutes.”
- “Passed, not checked”
- “Show Finish in Lark”
- “Show”
- “Open Lark Developer Console”
- “Create a custom app, turn on”
- “Bot”
- “in Add Features, and import these in Permissions & Scopes:”
- “Lark sends MacBook Pro all messages of Iris’s groups. Sigo discards what is neither for Iris nor in its threads.”
- “App ID”
- “cli_...”
- “App Secret”
- “Paste the App Secret”
- “Checked”
- “Not done yet”
- “Sigo cannot check this”
- “Copy {{n}}”
- “Open in Lark: {{t.name}}”
- “Open”
- “Send this code to Iris in Lark. Whoever sends it first becomes its owner there.”
- “482 719”
- “Copy the code”
- “Open in Lark copies it too. It changes after 10 minutes.”
- “Sample QR code that opens the chat with Iris in Lark”
- “It stays on MacBook Pro. You stay paired.”
- “Group access”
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
- “Iris no longer answers on Telegram. You can still read the conversations here.”
- “Iris can now look things up for #eng. Everyone there sees its answers.”
- “Iris can no longer look things up for Payments.”
- “Connect”
- “Cancel”
- “Continue”
- “Finish later”
- “Sigo checks every few seconds”
- “Connecting...”
- “Sigo cannot read this app yet, so nothing is ticked. That is fine: go on when you have done these.”
- “Sigo can read only the permissions of this app. That is fine: go on when you have done these.”
- “Open in Lark”
- “Waiting for your code”
- “Import the permissions”
- “All 11 are granted.”
- “In Permissions & Scopes.”
- “Sigo ticks this when the version is published.”
- “Receive events through persistent connection”
- “Sigo cannot check this. Your code in step 4 shows that it works.”
- “Add the missing event”
- “Add three events”
- “Then publish a new version.”
- “All three are in version 1.0.0.”
- “In Event configuration.”
- “Receive callbacks through persistent connection”
- “Sigo cannot check this. Without it, the buttons in Lark do nothing.”
- “Publish a version”
- “Version 1.0.0 is published.”
- “Version 1.0.0 waits for your Lark administrator. You can close this and pair when it is approved.”
- “Do this last. The changes above count from then on.”
- “Create the app”
- “as Iris for Payments”
- “Finish in Lark”
- “not all checked”
- “Pair”
- “Not finished”
- “Next in Lark: publish a version.”
- “Continue setup”
- “Waiting for approval”
- “Your Lark administrator has to approve version 1.0.0. After that you pair with a code.”
- “Show in Lark”
- “Send Iris the code in Lark. Until then it answers nobody.”
- “Show code”
- “Iris will reconnect to Lark automatically.”
- “Still waiting for Lark. Check the connection on MacBook Pro.”
- “App Secret needed”
- “Iris moved to MacBook Pro. Enter the App Secret here to keep your groups and conversations.”
- “Enter App Secret”
- “App Secret rejected”
- “Lark refused it. If it was reset, copy the new one from Credentials & Basic Info.”
- “Turned off in Lark”
- “An administrator turned this app off or removed it. Your pairing and groups are kept. Ask to have it turned on again.”
- “Add chat app”
- “Where do you want to talk to Iris?”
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
- “It is in Credentials & Basic Info of the app Iris for Payments in Lark.”
- “Access for Payments team”
- “Remove Lark?”
- “Iris stops answering as Iris for Payments immediately. Outside conversations end. You can still read them in Bot home, and Lark keeps your messages. The app stays in your Lark console.”
- “Connect Iris to Lark”
- “Lark’s console is easier on a computer. You can do this in Sigo there.”
- “Iris answers from the messages addressed to it.”
- “Iris can use all its read permissions for the group. Its memory stays private.”
- “Telegram”
- “@iris_example_bot”
- “Payments team”
- “Release 0.2”
- “Lark”
- “Iris for Payments”
- “Paired. Send Iris a message in Lark. To use it in a group, add it there.”
- “M”
- “h1v1h-1Z”
- “Iris no longer answers in Lark. You can still read the conversations here.”
- “Add Lark”
- “Add Telegram”
- “Make a bot with BotFather and paste its token.”
- “Make an app in Lark’s console. It takes a few steps, and your administrator may have to approve it. Feishu is not supported yet.”
- “Use this app for Iris only: a second program would take some of its messages. Lark keeps your messages, also after you remove it here, and they are not end-to-end encrypted. Anyone with your Lark account can speak to Iris as you, read what it can read and start work in a new Worktree.”
- “Scan with another phone to open the chat with Iris there.”
- “Scan to open the chat with Iris on your phone.”
- “Copy permissions”
- “Copied”
- “Lark refused this App ID and App Secret. Copy both again from Credentials & Basic Info.”
- “Both are in Credentials & Basic Info. The App Secret stays on MacBook Pro.”
- “MacBook Pro could not reach Lark. Check its connection, then connect again.”
- “phone end”
- “Telegram rejected this token. Paste a new one from BotFather.”
- “Paste the token for your Telegram bot.”
