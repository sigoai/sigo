<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · Bot proposal card (BotProposalCard)

- Source: [BotProposalCard.dc.html](../BotProposalCard.dc.html)
- Source hash: `sha256:1c56035c6fcee40a`
- Page title: Component · Bot proposal card
- Group: Shared components
- Preview size: 680 × 760
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desk / ios / android | "desk" |
| `state` | enum | open / onMessage / now / full / signIn / longText / outsideText / models / noModel / creating / failed / offline / created / createdElsewhere / needsSignIn / declined / replaced | "open" |
| `bare` | boolean | true / false | false |
| `focused` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desk, bare=false, state=open / onMessage / now / full / signIn / longText / outsideText / models / noModel / creating / failed / offline / created / createdElsewhere / needsSignIn / declined / replaced | desktop | not-started | 0 |
| platform=desk, bare=false, state=open / onMessage / now / full / signIn / longText / outsideText / models / noModel / creating / failed / offline / created / createdElsewhere / needsSignIn / declined / replaced | web | not-started | 0 |
| platform=ios, bare=false, state=open / onMessage / now / full / signIn / longText / outsideText / models / noModel / creating / failed / offline / created / createdElsewhere / needsSignIn / declined / replaced | ios | not-started | 0 |
| platform=android, bare=false, state=open / onMessage / now / full / signIn / longText / outsideText / models / noModel / creating / failed / offline / created / createdElsewhere / needsSignIn / declined / replaced | android | not-started | 0 |
| platform=desk, bare=true, state=open / longText / models / failed | desktop | not-started | 0 |
| platform=desk, bare=true, state=open / longText / models / failed | web | not-started | 0 |
| platform=ios, bare=true, state=open / longText / models / failed | ios | not-started | 0 |
| platform=android, bare=true, state=open / longText / models / failed | android | not-started | 0 |

State screenshots (run `pnpm design:render BotProposalCard` into `docs/design/export/BotProposalCard/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desk, state=open, bare=false | dark | `BotProposalCard/platform-desk__state-open__bare-false.dark.png` |
| platform=desk, state=open, bare=false | light | `BotProposalCard/platform-desk__state-open__bare-false.light.png` |
| platform=desk, state=onMessage, bare=false | dark | `BotProposalCard/platform-desk__state-onMessage__bare-false.dark.png` |
| platform=desk, state=onMessage, bare=false | light | `BotProposalCard/platform-desk__state-onMessage__bare-false.light.png` |
| platform=desk, state=now, bare=false | dark | `BotProposalCard/platform-desk__state-now__bare-false.dark.png` |
| platform=desk, state=now, bare=false | light | `BotProposalCard/platform-desk__state-now__bare-false.light.png` |
| platform=desk, state=full, bare=false | dark | `BotProposalCard/platform-desk__state-full__bare-false.dark.png` |
| platform=desk, state=full, bare=false | light | `BotProposalCard/platform-desk__state-full__bare-false.light.png` |
| platform=desk, state=signIn, bare=false | dark | `BotProposalCard/platform-desk__state-signIn__bare-false.dark.png` |
| platform=desk, state=signIn, bare=false | light | `BotProposalCard/platform-desk__state-signIn__bare-false.light.png` |
| platform=desk, state=longText, bare=false | dark | `BotProposalCard/platform-desk__state-longText__bare-false.dark.png` |
| platform=desk, state=longText, bare=false | light | `BotProposalCard/platform-desk__state-longText__bare-false.light.png` |
| platform=desk, state=outsideText, bare=false | dark | `BotProposalCard/platform-desk__state-outsideText__bare-false.dark.png` |
| platform=desk, state=outsideText, bare=false | light | `BotProposalCard/platform-desk__state-outsideText__bare-false.light.png` |
| platform=desk, state=models, bare=false | dark | `BotProposalCard/platform-desk__state-models__bare-false.dark.png` |
| platform=desk, state=models, bare=false | light | `BotProposalCard/platform-desk__state-models__bare-false.light.png` |
| platform=desk, state=noModel, bare=false | dark | `BotProposalCard/platform-desk__state-noModel__bare-false.dark.png` |
| platform=desk, state=noModel, bare=false | light | `BotProposalCard/platform-desk__state-noModel__bare-false.light.png` |
| platform=desk, state=creating, bare=false | dark | `BotProposalCard/platform-desk__state-creating__bare-false.dark.png` |
| platform=desk, state=creating, bare=false | light | `BotProposalCard/platform-desk__state-creating__bare-false.light.png` |
| platform=desk, state=failed, bare=false | dark | `BotProposalCard/platform-desk__state-failed__bare-false.dark.png` |
| platform=desk, state=failed, bare=false | light | `BotProposalCard/platform-desk__state-failed__bare-false.light.png` |
| platform=desk, state=offline, bare=false | dark | `BotProposalCard/platform-desk__state-offline__bare-false.dark.png` |
| platform=desk, state=offline, bare=false | light | `BotProposalCard/platform-desk__state-offline__bare-false.light.png` |
| platform=desk, state=created, bare=false | dark | `BotProposalCard/platform-desk__state-created__bare-false.dark.png` |
| platform=desk, state=created, bare=false | light | `BotProposalCard/platform-desk__state-created__bare-false.light.png` |
| platform=desk, state=createdElsewhere, bare=false | dark | `BotProposalCard/platform-desk__state-createdElsewhere__bare-false.dark.png` |
| platform=desk, state=createdElsewhere, bare=false | light | `BotProposalCard/platform-desk__state-createdElsewhere__bare-false.light.png` |
| platform=desk, state=needsSignIn, bare=false | dark | `BotProposalCard/platform-desk__state-needsSignIn__bare-false.dark.png` |
| platform=desk, state=needsSignIn, bare=false | light | `BotProposalCard/platform-desk__state-needsSignIn__bare-false.light.png` |
| platform=desk, state=declined, bare=false | dark | `BotProposalCard/platform-desk__state-declined__bare-false.dark.png` |
| platform=desk, state=declined, bare=false | light | `BotProposalCard/platform-desk__state-declined__bare-false.light.png` |
| platform=desk, state=replaced, bare=false | dark | `BotProposalCard/platform-desk__state-replaced__bare-false.dark.png` |
| platform=desk, state=replaced, bare=false | light | `BotProposalCard/platform-desk__state-replaced__bare-false.light.png` |
| platform=ios, state=open, bare=false | dark | `BotProposalCard/platform-ios__state-open__bare-false.dark.png` |
| platform=ios, state=open, bare=false | light | `BotProposalCard/platform-ios__state-open__bare-false.light.png` |
| platform=ios, state=onMessage, bare=false | dark | `BotProposalCard/platform-ios__state-onMessage__bare-false.dark.png` |
| platform=ios, state=onMessage, bare=false | light | `BotProposalCard/platform-ios__state-onMessage__bare-false.light.png` |
| platform=ios, state=now, bare=false | dark | `BotProposalCard/platform-ios__state-now__bare-false.dark.png` |
| platform=ios, state=now, bare=false | light | `BotProposalCard/platform-ios__state-now__bare-false.light.png` |
| platform=ios, state=full, bare=false | dark | `BotProposalCard/platform-ios__state-full__bare-false.dark.png` |
| platform=ios, state=full, bare=false | light | `BotProposalCard/platform-ios__state-full__bare-false.light.png` |
| platform=ios, state=signIn, bare=false | dark | `BotProposalCard/platform-ios__state-signIn__bare-false.dark.png` |
| platform=ios, state=signIn, bare=false | light | `BotProposalCard/platform-ios__state-signIn__bare-false.light.png` |
| platform=ios, state=longText, bare=false | dark | `BotProposalCard/platform-ios__state-longText__bare-false.dark.png` |
| platform=ios, state=longText, bare=false | light | `BotProposalCard/platform-ios__state-longText__bare-false.light.png` |
| platform=ios, state=outsideText, bare=false | dark | `BotProposalCard/platform-ios__state-outsideText__bare-false.dark.png` |
| platform=ios, state=outsideText, bare=false | light | `BotProposalCard/platform-ios__state-outsideText__bare-false.light.png` |
| platform=ios, state=models, bare=false | dark | `BotProposalCard/platform-ios__state-models__bare-false.dark.png` |
| platform=ios, state=models, bare=false | light | `BotProposalCard/platform-ios__state-models__bare-false.light.png` |
| platform=ios, state=noModel, bare=false | dark | `BotProposalCard/platform-ios__state-noModel__bare-false.dark.png` |
| platform=ios, state=noModel, bare=false | light | `BotProposalCard/platform-ios__state-noModel__bare-false.light.png` |
| platform=ios, state=creating, bare=false | dark | `BotProposalCard/platform-ios__state-creating__bare-false.dark.png` |
| platform=ios, state=creating, bare=false | light | `BotProposalCard/platform-ios__state-creating__bare-false.light.png` |
| platform=ios, state=failed, bare=false | dark | `BotProposalCard/platform-ios__state-failed__bare-false.dark.png` |
| platform=ios, state=failed, bare=false | light | `BotProposalCard/platform-ios__state-failed__bare-false.light.png` |
| platform=ios, state=offline, bare=false | dark | `BotProposalCard/platform-ios__state-offline__bare-false.dark.png` |
| platform=ios, state=offline, bare=false | light | `BotProposalCard/platform-ios__state-offline__bare-false.light.png` |
| platform=ios, state=created, bare=false | dark | `BotProposalCard/platform-ios__state-created__bare-false.dark.png` |
| platform=ios, state=created, bare=false | light | `BotProposalCard/platform-ios__state-created__bare-false.light.png` |
| platform=ios, state=createdElsewhere, bare=false | dark | `BotProposalCard/platform-ios__state-createdElsewhere__bare-false.dark.png` |
| platform=ios, state=createdElsewhere, bare=false | light | `BotProposalCard/platform-ios__state-createdElsewhere__bare-false.light.png` |
| platform=ios, state=needsSignIn, bare=false | dark | `BotProposalCard/platform-ios__state-needsSignIn__bare-false.dark.png` |
| platform=ios, state=needsSignIn, bare=false | light | `BotProposalCard/platform-ios__state-needsSignIn__bare-false.light.png` |
| platform=ios, state=declined, bare=false | dark | `BotProposalCard/platform-ios__state-declined__bare-false.dark.png` |
| platform=ios, state=declined, bare=false | light | `BotProposalCard/platform-ios__state-declined__bare-false.light.png` |
| platform=ios, state=replaced, bare=false | dark | `BotProposalCard/platform-ios__state-replaced__bare-false.dark.png` |
| platform=ios, state=replaced, bare=false | light | `BotProposalCard/platform-ios__state-replaced__bare-false.light.png` |
| platform=android, state=open, bare=false | dark | `BotProposalCard/platform-android__state-open__bare-false.dark.png` |
| platform=android, state=open, bare=false | light | `BotProposalCard/platform-android__state-open__bare-false.light.png` |
| platform=android, state=onMessage, bare=false | dark | `BotProposalCard/platform-android__state-onMessage__bare-false.dark.png` |
| platform=android, state=onMessage, bare=false | light | `BotProposalCard/platform-android__state-onMessage__bare-false.light.png` |
| platform=android, state=now, bare=false | dark | `BotProposalCard/platform-android__state-now__bare-false.dark.png` |
| platform=android, state=now, bare=false | light | `BotProposalCard/platform-android__state-now__bare-false.light.png` |
| platform=android, state=full, bare=false | dark | `BotProposalCard/platform-android__state-full__bare-false.dark.png` |
| platform=android, state=full, bare=false | light | `BotProposalCard/platform-android__state-full__bare-false.light.png` |
| platform=android, state=signIn, bare=false | dark | `BotProposalCard/platform-android__state-signIn__bare-false.dark.png` |
| platform=android, state=signIn, bare=false | light | `BotProposalCard/platform-android__state-signIn__bare-false.light.png` |
| platform=android, state=longText, bare=false | dark | `BotProposalCard/platform-android__state-longText__bare-false.dark.png` |
| platform=android, state=longText, bare=false | light | `BotProposalCard/platform-android__state-longText__bare-false.light.png` |
| platform=android, state=outsideText, bare=false | dark | `BotProposalCard/platform-android__state-outsideText__bare-false.dark.png` |
| platform=android, state=outsideText, bare=false | light | `BotProposalCard/platform-android__state-outsideText__bare-false.light.png` |
| platform=android, state=models, bare=false | dark | `BotProposalCard/platform-android__state-models__bare-false.dark.png` |
| platform=android, state=models, bare=false | light | `BotProposalCard/platform-android__state-models__bare-false.light.png` |
| platform=android, state=noModel, bare=false | dark | `BotProposalCard/platform-android__state-noModel__bare-false.dark.png` |
| platform=android, state=noModel, bare=false | light | `BotProposalCard/platform-android__state-noModel__bare-false.light.png` |
| platform=android, state=creating, bare=false | dark | `BotProposalCard/platform-android__state-creating__bare-false.dark.png` |
| platform=android, state=creating, bare=false | light | `BotProposalCard/platform-android__state-creating__bare-false.light.png` |
| platform=android, state=failed, bare=false | dark | `BotProposalCard/platform-android__state-failed__bare-false.dark.png` |
| platform=android, state=failed, bare=false | light | `BotProposalCard/platform-android__state-failed__bare-false.light.png` |
| platform=android, state=offline, bare=false | dark | `BotProposalCard/platform-android__state-offline__bare-false.dark.png` |
| platform=android, state=offline, bare=false | light | `BotProposalCard/platform-android__state-offline__bare-false.light.png` |
| platform=android, state=created, bare=false | dark | `BotProposalCard/platform-android__state-created__bare-false.dark.png` |
| platform=android, state=created, bare=false | light | `BotProposalCard/platform-android__state-created__bare-false.light.png` |
| platform=android, state=createdElsewhere, bare=false | dark | `BotProposalCard/platform-android__state-createdElsewhere__bare-false.dark.png` |
| platform=android, state=createdElsewhere, bare=false | light | `BotProposalCard/platform-android__state-createdElsewhere__bare-false.light.png` |
| platform=android, state=needsSignIn, bare=false | dark | `BotProposalCard/platform-android__state-needsSignIn__bare-false.dark.png` |
| platform=android, state=needsSignIn, bare=false | light | `BotProposalCard/platform-android__state-needsSignIn__bare-false.light.png` |
| platform=android, state=declined, bare=false | dark | `BotProposalCard/platform-android__state-declined__bare-false.dark.png` |
| platform=android, state=declined, bare=false | light | `BotProposalCard/platform-android__state-declined__bare-false.light.png` |
| platform=android, state=replaced, bare=false | dark | `BotProposalCard/platform-android__state-replaced__bare-false.dark.png` |
| platform=android, state=replaced, bare=false | light | `BotProposalCard/platform-android__state-replaced__bare-false.light.png` |
| platform=desk, state=open, bare=true | dark | `BotProposalCard/platform-desk__state-open__bare-true.dark.png` |
| platform=desk, state=open, bare=true | light | `BotProposalCard/platform-desk__state-open__bare-true.light.png` |
| platform=desk, state=longText, bare=true | dark | `BotProposalCard/platform-desk__state-longText__bare-true.dark.png` |
| platform=desk, state=longText, bare=true | light | `BotProposalCard/platform-desk__state-longText__bare-true.light.png` |
| platform=desk, state=models, bare=true | dark | `BotProposalCard/platform-desk__state-models__bare-true.dark.png` |
| platform=desk, state=models, bare=true | light | `BotProposalCard/platform-desk__state-models__bare-true.light.png` |
| platform=desk, state=failed, bare=true | dark | `BotProposalCard/platform-desk__state-failed__bare-true.dark.png` |
| platform=desk, state=failed, bare=true | light | `BotProposalCard/platform-desk__state-failed__bare-true.light.png` |
| platform=ios, state=open, bare=true | dark | `BotProposalCard/platform-ios__state-open__bare-true.dark.png` |
| platform=ios, state=open, bare=true | light | `BotProposalCard/platform-ios__state-open__bare-true.light.png` |
| platform=ios, state=longText, bare=true | dark | `BotProposalCard/platform-ios__state-longText__bare-true.dark.png` |
| platform=ios, state=longText, bare=true | light | `BotProposalCard/platform-ios__state-longText__bare-true.light.png` |
| platform=ios, state=models, bare=true | dark | `BotProposalCard/platform-ios__state-models__bare-true.dark.png` |
| platform=ios, state=models, bare=true | light | `BotProposalCard/platform-ios__state-models__bare-true.light.png` |
| platform=ios, state=failed, bare=true | dark | `BotProposalCard/platform-ios__state-failed__bare-true.dark.png` |
| platform=ios, state=failed, bare=true | light | `BotProposalCard/platform-ios__state-failed__bare-true.light.png` |
| platform=android, state=open, bare=true | dark | `BotProposalCard/platform-android__state-open__bare-true.dark.png` |
| platform=android, state=open, bare=true | light | `BotProposalCard/platform-android__state-open__bare-true.light.png` |
| platform=android, state=longText, bare=true | dark | `BotProposalCard/platform-android__state-longText__bare-true.dark.png` |
| platform=android, state=longText, bare=true | light | `BotProposalCard/platform-android__state-longText__bare-true.light.png` |
| platform=android, state=models, bare=true | dark | `BotProposalCard/platform-android__state-models__bare-true.dark.png` |
| platform=android, state=models, bare=true | light | `BotProposalCard/platform-android__state-models__bare-true.light.png` |
| platform=android, state=failed, bare=true | dark | `BotProposalCard/platform-android__state-failed__bare-true.dark.png` |
| platform=android, state=failed, bare=true | light | `BotProposalCard/platform-android__state-failed__bare-true.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who=nova, size={{s.lineMark}})
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who=nova, size={{s.mark}})
- **ConnectorMark** (theme={{theme}}, platform={{platform}}, of={{r.of}}, size={{s.icon}})
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{r.who}}, size={{s.icon}})
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{m.who}}, size={{s.icon}})

## Token

`--danger`, `--elevation-composer`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-card`, `--surface-float`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“{{label}}”
  - if `{{line}}`
    - button type=“button”
      - if `{{line.who}}`
        - component **MarkIcon**
      - “{{line.result}}”
      - “{{line.note}}”
      - if `{{line.dot}}`
        - span role=“img” aria-label=“Needs you”
      - svg
  - if `{{card}}`
    - header
      - component **MarkIcon**
      - h3 “Create Nova?”
      - p “{{card.about}}”
    - each `{{card.rows}}` as `r`
      - “{{r.what}}”
      - if `{{r.of}}`
        - component **ConnectorMark**
      - if `{{r.text}}`
        - “{{r.text}}”
        - if `{{r.note}}` “{{r.note}}”
      - if `{{r.pick}}`
        - button aria-label=“Model: {{r.pick}}” aria-expanded=“{{r.open}}” type=“button”
          - if `{{r.who}}`
            - component **MarkIcon**
          - “{{r.pick}}”
          - svg
    - if `{{menu}}`
      - div role=“menu” aria-label=“Model”
        - each `{{menu}}` as `m`
          - button role=“menuitemradio” aria-checked=“{{m.on}}” type=“button”
            - if `{{m.tick}}`
              - svg
            - component **MarkIcon**
            - “{{m.name}}”
            - “{{m.note}}”
    - h4 “Its job”
    - p
      - “{{card.job}}”
      - if `{{cut}}` “{{cut}}”
    - if `{{cut}}`
      - button type=“button” “Show full text”
    - if `{{note}}`
      - p “{{note}}”
    - if `{{offline}}`
      - div role=“status”
        - p “Computer offline”
        - p “You can create Nova when MacBook Pro is back.”
    - if `{{problem}}`
      - p role=“status” “{{problem}}”
    - footer
      - each `{{buttons}}` as `b`
        - button type=“button”
          - “{{b.text}}”
          - if `{{b.key}}` “{{b.key}}”

## Copy

### Template

- “Needs you”
- “Create Nova?”
- “Model: {{r.pick}}”
- “Model”
- “Its job”
- “Show full text”
- “Computer offline”
- “You can create Nova when MacBook Pro is back.”

### Script (default data and state-switched copy)

- “Answer questions about the pull requests of acme-app: what changed, who waits for whom, and which checks failed. Change nothing.”
- “Watch the release of acme-app today. Tell me when a check of the release pull request fails, and when all have passed. Change nothing.”
- “Look at the pull requests in acme-app that wait for my review. Leave out drafts. Start with the one that has waited longest, and put labels on those that need a second reviewer. Never approve or merge.”
- “Look at the pull requests in acme-app that wait for my review. Leave out drafts. Start with the one that has waited longest, and say in one line what each changes. Change nothing on GitHub.”
- “When a pull request touches the payment code, say so first, and name the files. When its checks failed, say which one and since when. When two pull requests change the same file, put them next to each other”
- “Starts”
- “When you message it”
- “Now”
- “Weekdays at 9:00”
- “Uses”
- “GitHub”
- “Read only · Sign in after creating”
- “Read and write”
- “Read only”
- “Skills”
- “PR acceptance”
- “Model”
- “None is ready”
- “Nova starts when it has one”
- “Claude Code”
- “Computer”
- “MacBook Pro”
- “Meta+Enter”
- “Created Nova”
- “Starts tomorrow at 9:00”
- “on iPhone”
- “Needs you to sign in to GitHub”
- “Did not create Nova”
- “Changed the proposal of Nova”
- “Create Nova?”
- “Answers questions about the pull requests of acme-app.”
- “Watches the release of acme-app and tells you how it goes.”
- “Tells you which pull requests wait for you.”
- “Your plan”
- “Codex”
- “Cut here.”
- “more characters”
- “Show the full text to create it.”
- “Iris had read text from outside Sigo before it wrote this. Check that it is what you asked for.”
- “Nova was not created, and nothing was changed. The disk of MacBook Pro is full.”
- “Not now”
- “Creating…”
- “Try again”
- “Create”
