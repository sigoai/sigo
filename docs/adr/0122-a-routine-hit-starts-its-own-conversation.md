---
status: proposed
---

# A Routine Hit Starts Its Own Conversation, and a Trigger Is Never Consent

Date: 2026-12-29. Decided by the agent on delegation from the owner, who asked on 2026-12-29 for every decision here to be made for them under the brief "the best possible user experience, no regard for history, no technical debt, large changes are fine, sound architecture, no over-design, Rust and nsh best practice"; the owner has not reviewed it yet. Amends [ADR-0116](./0116-work-on-a-task-is-answered-on-the-task.md) (Routines are no longer a matter of the main conversation), [ADR-0057](./0057-bots-answer-only-with-a-real-model.md) ("Routines follow the Bot model unless the owner picks another"), [ADR-0105](./0105-outside-conversations.md) (who shares the slots beside the owner's conversation) and [Design Decision 0225](../design/decisions/0225-a-calm-bot-chat-and-two-pages.md) (what the line of a Routine opens). Answers the first `Open` point of [ADR-0110](./0110-connectors.md).

Before this change, a Routine did no work. The following observations describe the baseline on 2026-12-29:

- **A hit starts no turn.** `execute_routine_hit` in `sigo-routines` drops the trigger input, invents a turn ID, writes `Routine "X" ran: ...` to `routine_outputs`, and that line goes out as a push. The instructions never reach a model.
- **Everything before the hit is built:** schedules, repository conditions with hysteresis, sealed webhook calls through the Relay with an optional signature check, one record for each operation ID, and the settings card a Bot opens to propose a Routine.
- **The owner cannot see or start anything.** No client shows what a Routine did. `RunRoutineNow` has no button. The phone says that Routines are set on the computer.
- **Two settings have no reader.** Every Routine stores a `modelSlot` and every Bot a `routine_cheap` model, and no client can choose either.
- **A schedule may fire every second.**

Read for this, not tested: the source of Orca at `da9be680`, and on 2026-12-29 the documentation of OpenClaw, Hermes Agent, Multica, Goose, Claude Code and Codex. They agree on most of it: a new conversation for each run, a result that the product delivers and not the model, a way to say that there is nothing to report, a trigger that approves nothing, the text of a webhook as data, one run for what was missed, and a failure that is always shown.

## Decision

### A hit starts a conversation of its own (P1, P2)

- **A Routine hit** is one firing of a Routine's trigger or one request to `Start now`, counted once however often it is delivered.
- **Each hit that starts gets a Routine conversation:** a Bot conversation with a clean context, seen by the Bot's owner only. Its first turn is the **Routine turn**, which reads the instructions and what the trigger brought.
- **It is not the main conversation,** for three reasons. A message of the owner would steer a Routine turn that happens to run. The text of a webhook would taint the main conversation until the owner empties it, so the owner's own word would wait on a card. And every hit would stay in the context of every later message.
- **The owner answers where the result is.** A Routine conversation takes the owner's messages like any Bot conversation, so "merge the second one" is said under the digest, to a Bot that still has what it read.
- **The main conversation gets one line** at the time of a hit that reported, with the name of the Routine and the first line of its report. A press opens the Routine conversation. Nothing of the hit enters the context of the main conversation. Asked there, the Bot reads what its Routines reported with a read tool.
- **One line passes from a hit to the next:** when the Routine last reported, and what, shortened. Sigo writes it into the prompt. There is no notepad.
- **Work is still a Task** (ADR-0104, ADR-0116). A Routine turn runs no command and writes no file. What needs an agent becomes a Task, and the events of that Task do not come back to the Routine conversation.
- **A Routine keeps its newest 100 hits** with their conversations. One that still asks the owner something, or that the owner wrote in, stays until the Routine is deleted.

### A trigger is never consent (P4 over P1)

- **The prompt has three voices.** The instructions are the owner's words. Which Routine it is, what fired, when it was planned and what time it is now are Sigo's. Everything a webhook call carried is inside the fence, as data.
- **`Schedule` and `Condition`:** the turn starts untainted, with the tools of the main conversation. Nobody outside chose its words or its moment.
- **`Webhook` with a signature check:** the turn starts tainted. The service is the one the owner named, so its text is trusted like the answer of a connector: the Bot may create and dispatch Tasks, and a write to its own state waits on a card.
- **`Webhook` without a signature check:** whoever has the address chooses the words and the moment. The Bot reads, and can only propose a Task that its owner starts, as in an Outside conversation (ADR-0105). The editor says so beside the signature field.
- **An external send waits on a card in every hit,** as it does everywhere.
- **No Routine is made, changed or deleted from a Routine conversation.**
- **Nothing is approved in advance.** A card of a hit is a card like any other: it counts for `Needs you`, sends a push, and is answered on any device.

### The result (P1)

- **The last reply of the Routine turn is what the hit reported.**
- **Nothing to report is a tool call,** `routine_nothing_to_report`, and never a word in the reply. Such a hit sends no push and puts no line in the main conversation. It stays in the list of the Routine.
- **A report goes where a decision goes:** a push, within the cooldown and the mute that exist, an unread mark on the Bot, and the owner's direct chat in a chat app (ADR-0109). A reply that quotes the report by its message ID goes to that Routine conversation. A message without quote metadata goes to Main. A report alone is never `Needs you`.
- **A failed hit is always in the list,** with what failed and the next step. The owner is told once for each Routine in 24 hours. This is the push that ADR-0110 left open for a connection that broke with nobody there.

### One model (P3)

- **A Routine turn uses the Bot model.** `modelSlot` and the `routine_cheap` model go. The cheap check is the `Condition` trigger, which calls no model.
- **A Routine needs the owner's own model,** as [ADR-0046](./0046-feature-plans-own-models-and-one-billing-channel.md) says.

### A hit that cannot start waits, and what bounds it (P1, P5)

- **It waits** while the computer is off, the Bot model is not `Ready`, or every slot is taken. A `Schedule` or `Condition` Routine keeps only its latest waiting hit; webhook calls merge by their entity key, as today. While the owner can end the wait, the row of the Routine says how.
- **After the computer was off, one hit starts:** the latest that was missed. The prompt says when it was planned, so "yesterday" in a report still means the right day.
- **A Routine works one turn at a time.** A turn that waits for its owner does not hold the next hit. A newer hit of a `Schedule` or `Condition` Routine supersedes what the earlier one still asks. A webhook call is its own work and waits until it is answered.
- **A schedule fires at most once in five minutes.** A condition may be checked more often.
- **No time limit is added.** A turn already ends after 32 tool steps, and a model that says nothing is given up.
- **A restart requeues the same turn** after the first two interruptions. The third interruption fails the hit.
- **Five failed hits in a row switch the Routine off** and say why. A hit that waits has not failed.
- **Routine conversations share the three slots** beside the main conversation with Outside conversations.

### Who owns what (P2)

- **`routines` owns the hit:** what fired, when, whether it waits, how it ended, and a shortened copy of the report for lists and alerts.
- **`bots` owns the Routine conversation and its turns.** The report is read from there.
- **A hit starts its turn through a port of `sigo-routines`** that `sigo-runtime` implements, because `sigo-bots` already depends on `sigo-routines` (ADR-0031). The end of the turn goes back through the port `sigo-bots` has for Routines, in the transaction that ends the turn.

### Where it is seen (P1)

- **A Routine has a page:** what starts it, its instructions, and its hits from the newest, each with its time and what it reported or why it did not. A hit opens its conversation.
- **`Start now`** starts a hit at once. For a `Webhook` Routine it uses the latest call, and is off without one. The interface never says "run".
- **The phone reads, answers, switches a Routine on and off, and starts it.** A Routine is made and changed there by asking the Bot, which opens the settings card. The phone has no form for it.

## Considered options

- **Run it in the main conversation,** on the wake-up that exists. The least code, and what ADR-0116 drew. Rejected for the three reasons above.
- **One conversation for each Routine, emptied at every hit.** What the owner asks after a report would lose its context at the next hit, and a turn that waits for the owner would hold every later one.
- **One conversation for each Routine that is never emptied.** It drifts and costs more with every hit, and one webhook call would taint all that follow.
- **A note in the main conversation that the Bot reads with the owner's next message,** as Orca has. A second, shortened copy of the report with a read mark of its own. Answering where the report is needs neither.
- **A word for silence in the reply,** `NO_REPLY` or `[SILENT]`. Hermes Agent has reports of it misspelt and posted, and of real reports swallowed. A tool call cannot be misspelt.
- **Every webhook only proposes.** Safe, and it ends flows such as the official skill `Sentry hotfix`, although the text of a signed service is no less trusted than the answer of a connector. **Every webhook acts:** a leaked address would let a stranger start agents.
- **A model for each Routine, or a cheap one for each Bot.** No client ever offered either, and a second model is a second readiness to explain.
- **A grace time for missed hits,** a setting in Orca and half the period in Hermes Agent. A laptop that sleeps at 9:00 is the normal case, and its owner wants the digest at 10:30.
- **A notepad for each Routine,** as OpenClaw and Hermes Agent have. Not until the one line is not enough.
- **A shell command before the hit,** as Orca has. The `Condition` trigger is that check, without a shell.

## Consequences

- **Contracts change with a migration (P4).** In `bots.sqlite`: an owner's conversation gains a scope and need not have the ID of its Bot; Routine hits replace `routine_outputs`, whose rows record no work and are deleted; `model_slot` and `routine_cheap_json` go; a schedule under five minutes is switched off and says why. `sigo.routines.v1` gains hits and loses `RoutineOutputRecord` and `model_slot`.
- **The scope of an owner's conversation is the first part of ADR-0116 to be built.** Side conversations and Task conversations add theirs to it.
- **Changed with the code:** `docs/domain-model.md`, `docs/bot-durable-turn-state-machine.md` with its crash matrix, `docs/agents/storage-dictionary.md` and `docs/client-capabilities.md`. The glossary describes the implemented Routine terms.
- **Design:** the Routine page is new, and the boards `BotBlocks`, `DeskBotChat` and `IOSBotChat` draw the line of a Routine and its conversation. Design Decision 0225 keeps the line and changes what it opens.
- **It is accepted when:** (1) a schedule that came due while the computer was off starts one conversation once it is on, and its prompt names the planned time; (2) a restart in the middle of a Routine turn leaves one conversation and one report; (3) an unsigned webhook call that asks for work ends in a proposal and a signed one in a Task; (4) a hit with nothing to report sends no push and adds no line; (5) a message in the main conversation during a Routine turn steers nothing.

## Acceptance evidence (P5)

On 2026-12-29, the compiled CLI ran with an isolated `herdr-core` and scripted model responses. The tests below cover the five criteria in order. The Web assertion checks rendering separately.

| Criterion            | Passing observation                                                                                                                                                 | Test                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| 1. Catch-up          | After a daemon stop with an hourly Schedule two hours overdue, one hit started. Its model request included the planned time in UTC.                                 | `an overdue Schedule`                                     |
| 2. Restart           | Killing Runtime before the report committed left one conversation, one first turn and one assistant message after recovery.                                         | `sigkill_during_a_routine_recovers_one_report_then_idles` |
| 3. Webhook authority | Unsigned requests produced proposals. A bad signature produced no hit. A valid signature allowed a Task.                                                            | `Webhook signatures`                                      |
| 4. Quiet result      | The tool left the notification timestamp unset and the unread flag off. Main omitted the quiet row. Plain text saying "Nothing to report." still produced a report. | `stay quiet` and `routine-reports.test.tsx`               |
| 5. Main isolation    | Main returned `steered: false` and answered before the Routine finished. Neither conversation contained the other's input.                                          | `an overdue Schedule`                                     |

Reproduce from the repository root with dependencies installed and `hc` on PATH:

```sh
export SIGO_TEST_HC="$(command -v hc)"
cargo build --locked -p sigo
export SIGO_TEST_CLI="${CARGO_TARGET_DIR:-$PWD/target}/debug/sigo"
VITE_SIGO_TEST_HOOKS=1 pnpm exec turbo run build --filter=@sigo/web --filter=@sigo/server --filter=@sigo/relay-worker
pnpm test:e2e --project=web --workers=1 tooling/tests/rust-routines.spec.ts -g 'overdue Schedule|stay quiet|Webhook signatures'
cargo test --locked -p sigo --test integration bot_durable_turns_sigkill::routine::
pnpm --filter @sigo/web exec vitest run src/features/routines/routine-reports.test.tsx
cargo test --locked -p sigo-runtime --lib -- chat_tests::routines lark_quotes_reach
```

## Open

- **Plan limits.** Enforcement of the Routine count in ADR-0046 is outside this decision.
- **Model choice of silence is unverified.** A scripted Anthropic response and a scripted OpenAI-compatible response both reached `routine_nothing_to_report`. Those scripts supply the tool call. There were zero live provider or coding plan trials because acceptance used no real credentials. No reliability rate can be inferred for any model.
- **Live quote forwarding is unverified.** The Telegram and Lark test doubles each returned a quoted report ID in one routing scenario. Both replies reached the matching conversation and both ordinary messages reached Main. No live account was used, so the tests measure routing once the metadata arrives.
- **Physical sleep and wake are unverified.** One forced interruption before report commit recovered a single report. Three interruptions failed the hit without a report. Killing Runtime does not simulate a brief macOS wake or measure network readiness. No physical sleep cycle was performed on the shared computer. These results do not establish whether a two-minute delay like Orca's would help.
