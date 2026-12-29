<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · What a Bot sends in Lark (BotLarkCards)

- Source: [BotLarkCards.dc.html](../BotLarkCards.dc.html)
- Source hash: `sha256:870f49510b8ce761`
- Page title: Desktop · What a Bot sends in Lark
- Group: Desktop / Web
- Preview size: 680 × 760
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `moment` | enum | arrived / quick / working / workingGroup / answered / answeredGroup / stopped / failed / long / decision / question / chosen / textOnly / private / notAllowed | "working" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| moment=arrived / quick / working / workingGroup / answered / answeredGroup / stopped / failed / long / decision / question / chosen / textOnly / private / notAllowed | desktop | not-started | 0 |

State screenshots (run `pnpm design:render BotLarkCards` into `docs/design/export/BotLarkCards/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| moment=arrived | dark | `BotLarkCards/moment-arrived.dark.png` |
| moment=arrived | light | `BotLarkCards/moment-arrived.light.png` |
| moment=quick | dark | `BotLarkCards/moment-quick.dark.png` |
| moment=quick | light | `BotLarkCards/moment-quick.light.png` |
| moment=working | dark | `BotLarkCards/moment-working.dark.png` |
| moment=working | light | `BotLarkCards/moment-working.light.png` |
| moment=workingGroup | dark | `BotLarkCards/moment-workingGroup.dark.png` |
| moment=workingGroup | light | `BotLarkCards/moment-workingGroup.light.png` |
| moment=answered | dark | `BotLarkCards/moment-answered.dark.png` |
| moment=answered | light | `BotLarkCards/moment-answered.light.png` |
| moment=answeredGroup | dark | `BotLarkCards/moment-answeredGroup.dark.png` |
| moment=answeredGroup | light | `BotLarkCards/moment-answeredGroup.light.png` |
| moment=stopped | dark | `BotLarkCards/moment-stopped.dark.png` |
| moment=stopped | light | `BotLarkCards/moment-stopped.light.png` |
| moment=failed | dark | `BotLarkCards/moment-failed.dark.png` |
| moment=failed | light | `BotLarkCards/moment-failed.light.png` |
| moment=long | dark | `BotLarkCards/moment-long.dark.png` |
| moment=long | light | `BotLarkCards/moment-long.light.png` |
| moment=decision | dark | `BotLarkCards/moment-decision.dark.png` |
| moment=decision | light | `BotLarkCards/moment-decision.light.png` |
| moment=question | dark | `BotLarkCards/moment-question.dark.png` |
| moment=question | light | `BotLarkCards/moment-question.light.png` |
| moment=chosen | dark | `BotLarkCards/moment-chosen.dark.png` |
| moment=chosen | light | `BotLarkCards/moment-chosen.light.png` |
| moment=textOnly | dark | `BotLarkCards/moment-textOnly.dark.png` |
| moment=textOnly | light | `BotLarkCards/moment-textOnly.light.png` |
| moment=private | dark | `BotLarkCards/moment-private.dark.png` |
| moment=private | light | `BotLarkCards/moment-private.light.png` |
| moment=notAllowed | dark | `BotLarkCards/moment-notAllowed.dark.png` |
| moment=notAllowed | light | `BotLarkCards/moment-notAllowed.light.png` |

## Shared components

Does not reference shared components.

## Token

`--danger`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fill-faint`, `--fill-regular`, `--fill-strong`, `--font-mono`, `--font-sans`, `--label-blue`, `--line`, `--line-control`, `--line-hair`, `--radius-capsule`, `--radius-inner`, `--radius-row`, `--status-done`, `--surface-canvas`, `--surface-card`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- header
  - h1 “{{title}}”
  - p “{{why}}”
- p “{{place}}”
- ol aria-label=“Chat in Lark, sketched”
  - each `{{messages}}` as `m`
    - li
      - “{{m.letter}}”
      - “{{m.who}}”
      - if `{{m.text}}`
        - p
          - if `{{m.at}}` “{{m.at}}”
          - “{{m.text}}”
      - if `{{m.voice}}`
        - p role=“img” aria-label=“A voice message”
          - svg
          - “{{m.voice}}”
      - if `{{m.card}}`
        - article aria-label=“Card from Iris”
          - if `{{m.card.title}}`
            - h2 “{{m.card.title}}”
          - if `{{m.card.line}}`
            - svg
            - “{{m.card.line}}”
            - if `{{m.card.stop}}`
              - button type=“button” “Stop”
          - each `{{m.card.parts}}` as `p`
            - if `{{p.head}}`
              - h3 “{{p.head}}”
            - if `{{p.say}}`
              - p “{{p.say}}”
            - if `{{p.code}}`
              - pre “{{p.code}}”
            - if `{{p.rows}}`
              - div role=“table”
                - div role=“row”
                  - b role=“columnheader” “Day”
                  - b role=“columnheader” “Receipts”
                  - b role=“columnheader” “Sent twice”
                - each `{{p.rows}}` as `r`
                  - div role=“row”
                    - span role=“cell” “{{r.day}}”
                    - span role=“cell” “{{r.all}}”
                    - span role=“cell” “{{r.twice}}”
          - if `{{m.card.choices}}`
            - each `{{m.card.choices}}` as `c`
              - button type=“button” “{{c}}”
          - if `{{m.card.button}}`
            - button type=“button” “{{m.card.button}}”
          - if `{{m.card.grey}}`
            - p “{{m.card.grey}}”
      - if `{{m.reaction}}` “{{m.reaction}}”
- footer
  - p
    - “Sent as:”
    - code “{{made}}”

## Copy

### Template

- “Chat in Lark, sketched”
- “A voice message”
- “Card from Iris”
- “Stop”
- “Day”
- “Receipts”
- “Sent twice”
- “Sent as:”

### Script (default data and state-switched copy)

- “M8 2.500a5.500 5.500 0 1 0 0 11 5.500 5.500 0 0 0 0-11ZM8 5v3l2 1.500”
- “m3 8.500 3.300 3.300L13 5”
- “M4.500 4.500h7v7h-7Z”
- “M8 2.500 14 13H2ZM8 6.500v3M8 11.300v.1”
- “Z”
- “Mei”
- “M”
- “Iris for Payments”
- “I”
- “yes past”
- “warn past”
- “OnIt Iris for Payments”
- “Why did some receipts arrive twice on Friday?”
- “Which test covers the Safari button?”
- “@Iris for Payments”
- “The payment provider waits 10 seconds for an answer. On Friday the webhook took 12, so the provider sent the same payment again, and each call wrote a receipt.”
- “Direct chat”
- “Payments team”
- “column_set, div with standard_icon, button (callback)”
- “div with standard_icon”
- “The message arrives”
- “A reaction at once, before a model is asked. In a group only on a message that mentions Iris.”
- “reaction OnIt”
- “The answer is there within 3 seconds”
- “No card in between.”
- “Is the payment page up?”
- “Yes. It opened in 0.8 seconds just now.”
- “It takes longer, direct chat”
- “One card with the step it is at. The step changes in place, and nobody is notified.”
- “Reading Friday’s webhook log”
- “It takes longer, group”
- “In a thread under the question, and without the step: it could name a file, a tool or a connection. Stop works for Mei, who asked, and for the owner.”
- “Working”
- “The answer, direct chat”
- “The card shrinks to one line. The answer is a message of its own, so that it can notify.”
- “Done in 42 seconds”
- “; then markdown”
- “The answer, and going on in the thread”
- “Mei mentioned Iris in this thread, so the next question needs no mention. It gets no reaction, because Iris may stay silent on it.”
- “Done in 18 seconds”
- “The checkout test opens the pay window in Safari 17 and presses the button. Safari 16 is not covered.”
- “And with pop-ups blocked?”
- “Yes, in the same test. It expects the message that asks to allow pop-ups.”
- “Stopped”
- “The line says who stopped it. No other message follows.”
- “Stopped by zio-314”
- “Failed”
- “What happened and what to do come as a message, so that it can notify. In a group it is only: I could not finish this. My owner can see why in Sigo.”
- “Not finished”
- “I could not finish this, because the model did not answer. Send your message again, or choose another model in Sigo.”
- “Open in Sigo”
- “; then markdown, button (open_url)”
- “A long answer”
- “Split below 30 KB, never inside a code block, with three tables at most in a card. The next part follows as the next message.”
- “What happened”
- “The webhook wrote a receipt for every call, also when the same payment came again.”
- “Thu, Dec 17”
- “Fri, Dec 18”
- “Sat, Dec 19”
- “What stops it”
- “if (await receipts.exists(payment.id)) return await receipts.send(payment)”
- “What is left”
- “The 37 people have not been told yet. I can write the message for them.”
- “markdown (headings, table, code block); then markdown”
- “A decision for a Trusted device”
- “What it is about and one button that opens it. Lark never approves, declines or accepts, and an answer typed here does not either.”
- “Iris needs your approval”
- “Add an index to the orders table?”
- “You can answer this only in Sigo.”
- “header, markdown, button (open_url), markdown”
- “A Question, direct chat”
- “A press is the same as typing that answer, and counts only from the paired owner. A group never sees it.”
- “Iris has a question”
- “How far back should I look for double receipts?”
- “Only Friday”
- “The last 30 days”
- “Or reply to this message with your answer.”
- “header, markdown, button (callback) for each choice, markdown”
- “A Question, answered”
- “The buttons are gone, wherever it was answered: with a press, with a reply or in Sigo. A late second press finds nothing to press.”
- “You answered: The last 30 days”
- “Reading the receipts of 30 days”
- “header, markdown, markdown; then”
- “Neither text nor a picture”
- “For voice, video, stickers and forwarded chats, and for files until Iris can read them.”
- “I can read text and pictures. I cannot listen to voice messages or watch videos.”
- “Somebody else, direct chat”
- “At most once an hour. It does not say who the owner is.”
- “Priya”
- “P”
- “Hi, can you look up an order for me?”
- “This Bot is private.”
- “A group that is not allowed”
- “Once in each group, after the first mention. Then nothing.”
- “Design Crit”
- “Can you summarize this?”
- “My owner has to allow this group in Sigo before I can answer here.”
