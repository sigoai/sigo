# Sample data

All boards show **one** person's day, so two boards can be put side by side and still agree (checklist section 5). Take names, numbers and words from here. If a board needs something new, add it here first.

`pnpm design:check` (`sample-data`) fails on names that were used before and are not in this world.

## People and account

- The person: `zio-314`, `zio@example.com`; at work `acme-zio`, `zio@work.example`. Plan: Pro. Devices: `iPhone`, `iPad` and `Chrome`. In a Workspace: letter `Z`.
- Workspace members of `Payments` (key `PAY`): `Leen` (owner), `Mei`, `Ana`, `Ken` and `zio-314` as members, `Sam` as guest. A second Workspace: `Design Crit`, owned by Ana. Of their own: `Side project` (`SIDE`) and `Home lab` (`LAB`). A new Bot is called `Nova`; it is on `MacBook Pro` where a board needs a second Bot there. `Dana` (`dana@example.com`) is invited to Payments and `Priya` (`priya@example.com`) asks to join. `Noor` has left Payments; what Noor wrote stays, with `Former member` beside the name. What only an owner sees is seen as Leen. Leen works on `Leen’s MacBook` and Ken on `Ken’s MacBook`; nobody else sees more of these computers than their names.

## Computers, Spaces and work

| Computer                 | Spaces                         | Work                                                                                                                                                                                                                                                                      |
| ------------------------ | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MacBook Pro` (this one) | `sigo`, `shop-web`, `acme-app` | In `sigo`, branch `feat/sigo-13`: `SIGO-13 wrap-up` (Claude Code, needs you, 12m), `Computer slowdown check` (Antigravity, needs you, 4m), `Audit terminal shortcuts` (Claude Code, done, 1h), `pnpm dev:web` (terminal). In `shop-web`: `Review MR 769` (Codex, working) |
| `Mac mini`               | `explainers`, `media`          | `Sentry on-call` works here                                                                                                                                                                                                                                               |
| `vps-tokyo` (server)     | `service-api`, `relay`         | In `service-api`: `Metrics API` (Antigravity, working). This is the computer that is offline when a board needs one                                                                                                                                                       |

- In the browser, Devices also lists the development computers `MacBook Pro (main)` and `MacBook Pro (feat-sigo-13)`, offline for 2 days: `5 of 10` computers.
- Only where a board has to show a lot: the computers `Mac Studio`, `vps-berlin` and `build-linux` as well, 30 things that need you, and first `Move the workspace sync contract to version 3 and migrate old data` (Codex, `shop-web`, 2h).
- Bots: `Iris` (Cloud computer, needs you, 9m), `Sentry on-call` (Mac mini, working), `PR acceptance` (MacBook Pro, idle). Besides `PAY-41`, Iris works on Tasks of `Side project`: `SIDE-12 Add an index to the orders table`, `SIDE-13 Make the checkout page open faster`, `SIDE-11 Let two coupons work together`, `SIDE-14 Remove the old payment code`. Iris uses DeepSeek, Sentry on-call OpenRouter, PR acceptance Anthropic.
- On the cards of a Bot, its Tasks are Local Tasks and have no key: `Fix Safari pay click`, never `PAY-41`.
- The terminal of SIGO-13 wrap-up lists `SIGO-19 mobile forms`, `SIGO-20 mobile overlays`, `SIGO-21 mobile display` and `SIGO-22 completeness`, and `pnpm check` with `412 passed`.
- Connectors, by computer. They are kept on an ordinary computer, never on a Cloud computer, so where a board shows them Iris works on MacBook Pro. MacBook Pro: GitHub `zio-314` (Iris and PR acceptance, Read and write), GitHub `zio-314, only acme-app` (Nova, Read only), Linear `Payments` (Iris, Read and write; Nova, Read only), Sentry `acme-app` (Iris, Read only), Notion `Payments wiki` (Nova, Read and write), `Acme wiki` at `wiki.acme.example`, added by URL (Iris, Read and write), Vercel `zio-314` (no Bot). Mac mini: Sentry `acme-app` (Sentry on-call, Read and write), Linear `Payments` (Sentry on-call, Read only). Nova is named only here. The sign-in that expires is Linear's, and Sentry's where a Routine fails, the server that changes is Acme wiki, and the offline computer is Mac mini. GitHub's code is `WDJB-MJHT`.
- The official site (`WebHome`) shows the same day.
- Where a board shows what zio-314 pinned: `shop-web` with its worktree `fix/safari-pay`, `Iris`, `SIGO-13 wrap-up`, `Instant payouts` and `Metrics API`, in this order. The long list and the one with an offline computer are in `DeskShell` (`pinned`).
- **Three things need you**: SIGO-13 wrap-up, Iris, Computer slowdown check, in this order. One result to look at: Audit terminal shortcuts.

## The questions, word for word

| Who                      | Question                                                                                            | Options                                                                                                                                                                                                              |
| ------------------------ | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SIGO-13 wrap-up          | `Mark the Android items as unverified and move on to done?`                                         | `Mark as unverified`, `Wait for Android`. In a terminal also `Other reply…`                                                                                                                                          |
| Its context              | `All four sub-tickets are merged and check passes. Android was only tested up to the pairing page.` |                                                                                                                                                                                                                      |
| Iris, guardrail          | `Add an index to the orders table?`                                                                 | `Approve`, `Decline with note…`. Rule: `Production writes need your approval.` Will run: `psql "$PROD_DATABASE_URL" -f migrations/0312_orders_idx.sql`. Facts: `Lock under 2 s expected · passed on staging`         |
| Iris, Review             | `Fix Safari pay click`                                                                              | `Accept`, `Request changes…`. r1, 6 files, `+142 −38`. Not verified: `VoiceOver reads the button label and the price`. Met: `The pay window opens within 300 ms in Safari 17`, `Chrome and Firefox behave as before` |
| Iris, failed             | `The agent could not finish this Task. What now?`                                                   | `Tell Iris what to try…`, `Cancel Task…`. Task: `Upgrade Vite to 7.2`                                                                                                                                                |
| Iris, no Worktree        | `The Worktree could not be made. How should Iris go on?`                                            | `Try again`, `Tell Iris what to do…`, `Cancel Task…`. Task: `Fix Safari pay click`                                                                                                                                   |
| Several answers          | `Which Android checks should I run first?`                                                          | `Watching a terminal`, `Taking control of it`, `Typing with the keyboard on the screen`. SIGO-13 wrap-up                                                                                                             |
| Second question          | `Which phone should I use?`                                                                         | `Android emulator`, `Pixel over USB`                                                                                                                                                                                 |
| Permission               | `Allow this command?` It runs `gh pr merge 45 --squash --delete-branch`                             | `Yes`, `Yes, and do not ask again for gh pr merge`, `No`                                                                                                                                                             |
| Long list                | `Which language should I check first?`                                                              | 14 languages, from `English` to `Vietnamese`. Codex, `shop-web`                                                                                                                                                      |
| Computer slowdown check  | `Reading powermetrics needs sudo.`                                                                  | A password, typed into the panel of its chat                                                                                                                                                                         |
| Long options             | `Two shortcuts differ from the keymap. Which one is right?`                                         | `Change the app to match the keymap, as the docs say`, `Change the keymap to match the app, because people already use it`                                                                                           |
| Audit terminal shortcuts | Result: `Two wrong shortcuts are fixed`                                                             | `Open a pull request`, `Explain it to me`. On the phone `Change something…`, `Looks good`. 2 files, `+38 −12`                                                                                                        |

## Iris in chat apps

- Telegram: `@iris_example_bot`, named `Iris for Payments`, in the groups `#eng` and `Payments`.
- Lark: the app `Iris for Payments`, version `1.0.0`, in the groups `Payments team` (Answer only) and `Release 0.2` (Can read). `Design Crit` is a group that is not allowed. The pairing code is `482 719`; the App ID `cli_sample` and the masked App Secret are no credentials.
- In Lark, zio-314 asks `Why did some receipts arrive twice on Friday?` in the direct chat: 37 of 1,204 on Friday, December 18. Mei asks `Which test covers the Safari button?` in `Payments team`. Priya writes to Iris and is told `This Bot is private.`
- Iris asks in Lark: `How far back should I look for double receipts?` with `Only Friday` and `The last 30 days`.

## Images and files sent to Iris

`safari-pay.png` (1440 × 900, 412 KB), `safari-console.png` and `chrome-pay.png` with `People can’t pay in Safari. Can you look?`. `receipts-december.csv` (1.2 MB) with `Which of these arrived twice?`: 37 of 1,204. Not added: `pay-click.mov`, a video, and `safari-trace.zip`, over 20 MB. In `#eng (Telegram)`, Mei sends `payout-export.png` and zio-314 `payouts-november.csv` (1.2 MB).

## Routines of Iris

They need connectors, so where a board shows them Iris works on MacBook Pro.

| Name                          | Starts                                     | What it reported                                                                                      |
| ----------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `Check Sentry for new errors` | `Weekdays at 9:00`                         | Today, 9:00: `One new error since yesterday: the page fails when a cart has no address.` Error `7C04` |
| `Look into failed payouts`    | `When another service calls it`, a webhook | Today, 8:52: `The payout to Nordwind failed because its bank account is closed. No fix is needed.`    |
| `Tell me when CI fails`       | `When CI fails in acme-app`, a condition   | Today, 8:47: `The test for the coupon field broke it, in the change that Mei merged at 8:30.`         |

## Conversations of Iris

Besides its Main conversation, zio-314 has five Side conversations with Iris and two archived ones ([0238](../decisions/0238-a-bot-has-more-conversations-with-its-owner.md)). The list has the Main conversation on top and the others by their last message.

| Name                                                      | How the newest message begins                                          | At the end of its row                         |
| --------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------- |
| `Main conversation`                                       | `Add an index to the orders table?`                                    | Needs you                                     |
| `Double receipts on Friday`                               | `How many were sent twice?`                                            | Working. It began in the direct chat of Lark  |
| `Apple Pay on the web`                                    | `Three steps. The first needs a merchant ID from Apple.`               | 26m. Not read where a board shows that        |
| `Refunds after a partial capture`                         | `Then each card gets back its own share, the newest charge first.`     | 2h. The one that boards open                  |
| `Wording of the new prices`                               | `Then “per seat” it is, on every page.`                                | 1d. Not read where a board shows that         |
| `Can you compare the two PDF renderers for the invoices?` | `The new one is faster, but it breaks long tables.`                    | Dec 18. Never named, so its first words stand |
| `Safari 15 support`                                       | `I would keep the pay button working there and stop testing the rest.` | Archived, Dec 9                               |
| `Names for the Pro plan`                                  | `Then it stays Pro.`                                                   | Archived, Dec 4                               |

- In `Refunds after a partial capture`, today at 7:38: `When a card was only partly captured, what should a refund do?`, `Refund what was captured and release the rest of the hold. The bank does both at once, so the customer sees one line on the statement.`, `And when two cards paid?`, and the answer of the table. The message that has to wait is `Write that down as a rule for refunds.`, under it `Iris is busy in three other conversations. It answers here when one of them is done.`
- In `Safari 15 support`, on Dec 9 at 16:20: `Can we stop supporting Safari 15?`, `Yes. 5 of 100 customers have a Safari older than 16. I would keep the pay button working there and stop testing the rest.`
- A conversation that has no message yet asks `What is this one about?`

- In the Main conversation, what waits, fails or is written is always `Write the release notes for 0.2.0 from what was merged.`, then `And a shorter one for Telegram.` and `Leave out what only changed in the tests.`; for Sentry on-call `Look at the coupon tests too.` The plan that is used up is Codex, until 14:30; the message that waited longer than six hours was sent at 7:12.
- Memory: `Use pnpm, never npm` is remembered, `Release on Fridays` is corrected to `Release on Thursdays`, and `Ken is away until January 12` is forgotten.

## Outside conversations of Iris

People talk to Iris in two groups of Telegram, `#eng (Telegram)` and `Payments (Telegram)`. A third, `Checkout beta (Telegram)`, was removed.

| Title                                                                   | Source                     | Last active                                   |
| ----------------------------------------------------------------------- | -------------------------- | --------------------------------------------- |
| `The payout export times out`                                           | `#eng (Telegram)`          | Working, or 13m. Mei asks first, then zio-314 |
| `Which test covers the Safari button?`                                  | `Payments (Telegram)`      | 26m                                           |
| `Who looks at the checkout changes this week?`                          | `#eng (Telegram)`          | 2h                                            |
| `Why did some receipts arrive twice after the webhook retry on Friday?` | `Payments (Telegram)`      | 1d                                            |
| `Release notes for 0.2.0`                                               | `#eng (Telegram)`          | Dec 18                                        |
| `Can we still support Safari 15?`                                       | `Checkout beta (Telegram)` | Ended, Dec 9. Ana asks                        |

From the first one comes the proposed Task `Make the payout export faster`, `Asked by Mei in #eng (Telegram)`, 2m. What zio-314 writes to Iris in Telegram has `via Telegram` in the Bot conversation.

## Explainers

`How a terminal reaches your phone` (Claude Code, 29m), `Why the build takes 9 minutes` (Codex, 1h), `What happens when you sign in` (Claude Code, Dec 12), `Which agent answers your question` (Claude Code, Dec 11). Their own text may speak of Sigo's parts.

## Tasks and Projects of Payments

15 open, 16 finished. The Bots are yours, so what they have is in your `My tasks`. `zio-314` is "you". Due is empty when not set.

### Open

| Key    | Title                                           | Status            | Assignee | Due              | Project         | Bot and more                                                      |
| ------ | ----------------------------------------------- | ----------------- | -------- | ---------------- | --------------- | ----------------------------------------------------------------- |
| PAY-43 | Move invoices to the new PDF renderer           | Staging           | Mei      |                  |                 |                                                                   |
| PAY-73 | Rotate webhook signing secrets                  | Staging           | Leen     |                  |                 |                                                                   |
| PAY-74 | Send payout receipts in the merchant’s language | Staging           | zio-314  |                  | Instant payouts |                                                                   |
| PAY-75 | Show 3-D Secure errors next to the card field   | Staging           | Mei      |                  | Payments v2     |                                                                   |
| PAY-38 | Update pricing copy                             | Changes requested | zio-314  | Dec 18 (overdue) |                 |                                                                   |
| PAY-36 | Retry webhook deliveries with backoff           | In review         | Leen     |                  |                 | urgent                                                            |
| PAY-41 | Fix Safari pay click                            | In review         | Iris     | Dec 29           | Payments v2     | its result waits for you; sub-task of PAY-40                      |
| PAY-40 | Safari checkout fixes                           | In progress       | Mei      |                  | Payments v2     | 2 of 4 sub-tasks done                                             |
| PAY-39 | Refund flow for partial captures                | In progress       | Leen     |                  | Payments v2     | Claude Code on Leen’s MacBook, 2h                                 |
| PAY-46 | Apple Pay on web checkout                       | Next up           | zio-314  | Jan 8            | Payments v2     |                                                                   |
| PAY-45 | Safari 16 Apple Pay sheet fallback              | Next up           | Mei      |                  | Payments v2     | sub-task of PAY-40                                                |
| PAY-44 | Reconcile failed payouts                        | Todo              | Mei      |                  | Instant payouts | blocked by PAY-39 and by PAY-30, which is done; related to PAY-36 |
| PAY-42 | Remove the legacy coupon table                  | Todo              | Mei      |                  |                 |                                                                   |
| PAY-49 | Audit payout CSV export                         | Backlog           | zio-314  |                  | Instant payouts | blocked by PAY-39 and PAY-44                                      |
| PAY-48 | Saved cards for returning customers             | Backlog           | nobody   |                  | Payments v2     |                                                                   |

### Finished

| Key    | Title                                       | Status    | Assignee      | Project                          |
| ------ | ------------------------------------------- | --------- | ------------- | -------------------------------- |
| PAY-37 | Checkout button redesign                    | Done      | zio-314       | Payments v2                      |
| PAY-35 | Read the saved card aloud in the card menu  | Done      | zio-314       | Payments v2                      |
| PAY-34 | Check the pay window with pop-ups blocked   | Done      | Mei           | Payments v2 (sub-task of PAY-40) |
| PAY-33 | Reproduce the reports on Safari 16 and 17   | Done      | Mei           | Payments v2 (sub-task of PAY-40) |
| PAY-50 | Reproduce in Safari 17 with a WebKit trace  | Done      | Iris          | Payments v2                      |
| PAY-59 | Refund a whole order                        | Done      | Leen          | Payments v2 (sub-task of PAY-39) |
| PAY-29 | Pay button text wraps in German             | Done      | zio-314       | Payments v2                      |
| PAY-30 | Download the payout report by month         | Done      | Iris          | Instant payouts                  |
| PAY-32 | Move webhooks to the new queue              | Done      | PR acceptance | Webhook queue                    |
| PAY-28 | Receipts arrive twice after a webhook retry | Done      | Leen          | Webhook queue                    |
| PAY-31 | Remove the old deploy script                | Done      | zio-314       |                                  |
| PAY-27 | Archive the 2024 invoices                   | Done      | Mei           |                                  |
| PAY-47 | Support Safari 15                           | Canceled  | nobody        | (sub-task of PAY-40)             |
| PAY-62 | Try the headless browser renderer           | Canceled  | Mei           |                                  |
| PAY-63 | Keep both renderers behind a switch         | Canceled  | Mei           |                                  |
| PAY-26 | Refund fails when two cards paid            | Duplicate | Leen          | (duplicate of PAY-39)            |

Where `Find in view` looks into descriptions: `PAY-73` says `Each provider signs its events with a key of its own.`, `PAY-42` `no payout has used it since March.`, `PAY-36` `as soon as a payout fails at the bank, and again an hour later.`, and `PAY-26` `the second refund is taken from the next payout.` `payout` finds 6 of the 31 Tasks, and 3 more in descriptions.

Two more are used only where a Task mentions an Explainer: `PAY-80 Answer an agent from the lock screen` and `PAY-81 Terminal link in alerts`.

### Projects

| Project             | Status           | Lead    | Target           | Tasks done |
| ------------------- | ---------------- | ------- | ---------------- | ---------- |
| Payments v2         | In progress      | zio-314 | Jan 16           | 7 of 14    |
| Instant payouts     | In progress      | Mei     | Dec 18 (overdue) | 1 of 4     |
| Fraud rules         | Planned          | Leen    | Feb 27           | no Tasks   |
| Invoice archive     | Planned          | Mei     |                  | no Tasks   |
| Merchant onboarding | Paused           | Ken     | Mar 13           | no Tasks   |
| Webhook queue       | Completed Dec 11 | Leen    |                  | 2 of 2     |

### Project pages

Where a board shows a Project as a page that a Bot moves forward (`DeskProjectHome`), it has outcomes, and its open Tasks stand under them.

| Project         | Outcomes, with the Tasks done                                                                                                                                                                      | Works in                  |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| Payments v2     | `Every card payment settles through the new ledger` (3 of 5), `Safari and Apple Pay work as well as Chrome` (3 of 7), `European cards pass 3-D Secure without a second redirect` (1 of 2)          | `acme/pay`, `acme/ledger` |
| Instant payouts | `A failed payout is found and paid the same day` (0 of 1), `Every payout can be checked against the books` (1 of 2), `Merchants get a receipt they can read` (0 of 1)                              | `acme/pay`                |
| Tap to Pay      | New, led by zio-314: `A shop takes a card payment by holding the card to the iPhone` (0 of 2), `A declined card says why, and can be tried again` (0 of 1), `The shop can send a receipt` (0 of 1) | `acme/pay`, `acme/ledger` |
| Loyalty points  | Only where a board needs a Project from before that has nothing but a name. Led by zio-314                                                                                                         |                           |

- In Payments v2, Iris works on `PAY-41`, `PAY-46` and `PAY-48` (with Codex) for zio-314. It asks `Keep Apple Pay on the old path until January 16?` with `Keep the old path` and `Switch now`. On the pages of Projects Iris is on `MacBook Pro`, because it works in repositories there.
- What Iris asks before the plan of Tap to Pay: `Should shops take cards without a connection too?` with `Online only for now` and `With and without a connection`.
- What fails in Payments v2 is `PAY-48`: `Nobody can test saved cards yet`, with `Go on without this test, and say so in the result` and `Wait, I will add cards to the test account`.
- In Instant payouts, which Mei leads, `PAY-49` is zio-314's. When Iris works on it, it asks `Should the export list refunded payouts too?` with `List them with a minus` and `Leave them out, as today`.
- A Guest of Payments sees what zio-314 has elsewhere as Leen's, and Leen as the lead.
- Only where a board has to show pinned Projects of two Workspaces: `First customers` in `Side project`, led by zio-314.
- Only where a board has to show a lot: Payments v2 with 38 Tasks, 31 of them open, or under the name `Move all card payments to the new ledger before January ends` (60 characters).
- Only where a board has to show Chinese names: Payments v2 is `把所有银行卡收款迁移到新账本，并在一月底之前关闭旧的结算页面` and Instant payouts `商户即时到账`. An outcome is `部分退款之后，每一笔结算仍然能和银行对账单一一对上，不需要人工再去核对`, a Task `修复退款金额对不上的问题`, a long one `导出对账单时保留已退款的结算，并用负数标出，同时写清楚退款到账的日期和原来的订单号`, a branch `fix/退款金额对不上`, a decision `先只支持人民币结算，外币等一月之后再说`. Iris asks `导出的对账单要包含已退款的结算吗？` with `包含，用负数标出` and `不包含，和现在一样`. The words of Sigo itself stay English.
- Decided in Instant payouts by zio-314, without a Bot: `One payout a day, at 18:00`.
- Only where a board needs a Task that no outcome has yet: Mei adds `Check the new fees page on small phones` to Payments v2, which then has 15 Tasks. zio-314 finishes Payments v2 on January 15.
- zio-314 approved what Iris may do in Payments v2 on Dec 9: `acme/pay` and `acme/ledger`, 3 agents at once. `acme/ledger` was added the same day, one day after Leen gave the lead to zio-314.

Design Crit has the key `CRIT`; Ana owns it, Leen and zio-314 are members.

## Earlier versions

- `Checkout runbook`: `Before the Safari 17 release` (Leen, 1d). Its title was last edited by Noor, on Dec 4. Created by zio-314 on Dec 2.
- Description of `PAY-41`: `As support reported it` (Mei, Dec 20).
- Brief of `Payments v2`: `Before the ledger moved` (Leen, Dec 9).
- Names being typed: `Before the new checkout`, `Before the Safari 17.2 release`, `Checked with support`.

## Comments and updates

- On `Checkout runbook`, three open threads: Leen asks `Does this cover Apple Pay too?` (2d), Mei `Should going back come first?` (5m) and Mei `@zio-314 can you check this in Safari 17.2?` (20m). That mention waits in Workspaces and in `Updates` until zio-314 opens it here and answers `It works there too.` (now). A guest is not mentioned and sees two; the end of the Document shows two others, whose text is gone.
- `Updates` has 6: `PAY-41` (12m) and `Checkout runbook` (20m) mention you and Mei gave you `PAY-46` (35m); `PAY-39` (1h), `Incident log` (2h, Ana: `The second outage of Dec 9 is missing.`) and `PAY-38` (3h) are new.

## Codes, dates and versions

- Changes in `sigo` that are not committed: 5 files, `+46 −12`: `workbench-layout.tsx` +18 −4, `pane-drop.ts` new +11, `pane-frame.tsx` +12 −3, `pane-legacy.tsx` deleted −5, `package.json` +5.
- Today is Wednesday, December 23, 2026, 9:41. Verification code: `K7QM-2XFD`. Sigo `0.2.0`.
