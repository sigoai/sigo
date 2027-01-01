---
status: accepted
---

# The Bot Is a Foreman: Attempts on the Computer, Decisions with One Named Person

> Amended 2027-01-01 by [ADR-0133](./0133-a-bot-is-a-personal-agent-with-hands.md): a Bot will run commands and write files within its reach. Not implemented yet.

Date: 2026-12-26. Direction approved by the owner on 2026-12-26; the rules from "Lending" onward were decided by the agent on delegation from the owner under the brief "the best user experience, no legacy constraints, no technical debt, no over-design, large changes are fine, Rust and nsh best practice". Companion to [ADR-0103](./0103-one-task-kept-on-a-computer-or-a-workspace.md). Amends [ADR-0031](./0031-bot-agent-layering-capability-contexts-and-pi-engine-quarantine.md) (`Run` lifecycles), [ADR-0102](./0102-one-chat-state-computed-by-the-host.md) (who counts as watching) and `docs/bot-durable-turn-state-machine.md` (wakes and effect classes). Supersedes the `Run` of [Design Decision 0049](../design/decisions/0049-bot-model.md), the four card variants of [0050](../design/decisions/0050-bot-chat-and-cards.md), and "a delegated answer presses the agent's first option" in [0141](../design/decisions/0141-every-agent-request-answered-in-chat-and-bot-chat.md).

A Bot is meant to watch coding agents for its owner: hand out work, answer for the owner, check the result, and bring forward only what needs a person. Two numbers judge it: how often a finished Task interrupted its owner, and how many of the Bot's answers were corrected.

Reading the code on 2026-12-26 showed that the loop does not close. `bot_create_task` passes no repository and no checklist, so the agent starts in the home directory with only a title. A `Run` succeeds only when its process exits 0, and the default command is an interactive agent that does not exit. Nothing wakes the Bot when a `Run` ends. A failed launch is dropped and the Task stays `in_progress`. A failed worktree falls back to the user's own checkout. The delivery diff is taken against `HEAD`, so an agent that commits delivers nothing. Answers are chosen by keyword and press the first option, and a failed send is recorded as answered.

`Run` joined four things: a go at a Task, a terminal, an agent's conversation and a worktree. That is why "the process stopped" and "the work is done" could not be told apart.

## Decision

### Model

- **Attempt** is the one new concept: one go at a Task by one agent, ended exactly once as delivered, gave up, lost or canceled. A process exit, the end of an Attempt and the end of a Task are three separate facts. `Run` is deleted, and so is `Proof` (it is **Delivery evidence** everywhere).
- **No Session.** What continues between Attempts is the **Terminal** and the agent's **Conversation**, which already have owners (herdr-core, and the agent's own program). Sending work back starts a new Attempt in the same terminal and conversation; resuming a conversation continues the same Attempt.
- **Ownership is on the terminal.** A **Bot terminal** was started by the Bot, which may stop it and clean up. A **Lent terminal** was started by a person; the Bot reads and types and never stops it, closes it or touches its Worktree. Only a person lends and **takes back**. A terminal works at most one unfinished Attempt, enforced by a unique index.
- **The Bots context owns** Attempts, terminal ownership, delegated answers and results that were sent back. It refers to terminals and conversations by ID and never stores whether a terminal is alive; it reacts to what core reports.
- **Three kinds of decision, each with one named person:** `Question`, `Guardrail`, `Review`. The Bot's commands are `Dispatch`, `Answer`, `Send back`, `Present`, `Restart` and `Stop`. Accepting, approving a guardrail and lending are not among them, so the type system refuses them and no check is needed. A failure that needs a person is a `Question` with the failure and the next steps.
- **A Delivery revision exists only once presented.** What an agent hands in is the result of its Attempt. The Bot checks it against the Acceptance checklist and sends it back at most twice; only then is it presented and numbered. `Request changes` from a person resets that count. A lost or abandoned Attempt is restarted once by the Bot before a person is asked. An Attempt that the Bot stopped itself counts the same, so stopping never gives it more tries.

### Lending

- A person lends from the terminal or its `Agents` row. Asked in the Bot conversation, the Bot may only propose terminals on a card; the loan starts when the person chooses one.
- Lending asks for nothing. The Bot drafts a Local Task from the conversation so far and shows it, editable, and asks a `Question` only when it cannot tell what done means.
- A terminal whose conversation cannot be resolved (ADR-0086), that is on another computer or a Remote machine, or that is lent already, cannot be lent, and says why.
- The loan takes effect at once for watching and answering. The requirements are typed at the agent's next empty input and never interrupt it. If the agent stops first, they arrive as "before you finish, check these and report".

### Typing

A Bot is not a device and never takes control. It sends through the Host daemon's look-then-press path (ADR-0086, ADR-0102) and waits when the input holds text it did not put there; it has no "replace and send". If a person answers a request first, the Bot's answer is a Stale request and is not retried. The same holds in Bot terminals. A Bot with an unfinished Attempt counts as watching that terminal for its status only, and takes a full look when one of ADR-0102's four changes happens; an idle agent still has no timer.

### Reporting

- An agent reports through the `sigo` command, with a token it was given with its requirements: done, or gave up, and a summary. One mechanism serves Bot terminals and Lent terminals, because it needs nothing injected at launch. MCP injection was rejected for that reason.
- A later message to the agent brings a new token. The one before it works until Sigo knows that the message arrived: one that waits for the owner's unsent text must not take away the only command the agent has.
- The token is the whole proof of who reports. Code running as the same OS user is outside the threat model ([ADR-0063](./0063-sigo-cli.md)).
- A report is a claim, never a verdict. It and "the agent went quiet" both only wake the Bot.
- **Sigo lets the report command through in code.** Running it raises a permission request in the agent, and a summary that says "login" would hit a guardrail. Before guardrails are matched, Sigo recognizes exactly this Attempt's report command with its token and nothing chained after it, and allows it once. This is not a delegated answer, uses no model, and does not reach the owner at `Ask me everything`.
- **A failed report says what to do next,** for example that the sandbox blocked it and the same command should be run again outside the sandbox. The requirements say "until the command says it was reported", never "once".
- **An agent that goes quiet without reporting is asked once** for its report. When it stops again, its last words become a **Request** (SIGO-1320), because an agent can ask something in plain text that no dialog shows. The Bot answers it from the Task, passes it to the owner, or leaves the agent alone when it only waits for something that still runs. What the Bot does not decide goes to the owner, like any other Request. The Request ends when the agent goes on by itself. After the daemon was unreachable Sigo looks for itself; agents do not retry a report on their own.

### Evidence

- Sigo captures it; the agent does not supply it. At the start of an Attempt Sigo records the commit and a snapshot of uncommitted work. At the end it takes another snapshot, under a private ref that changes neither branch, index nor working tree. The diff is between the two, so committed, uncommitted and untracked work all appear.
- Checks are the commands and results in the agent's own conversation record. Sigo runs no project command itself in this version.
- Each checklist item reads met, not met, or not verified, with what shows it. The Bot never invents a result. After two send-backs a revision is presented with its unverified items marked.
- Without a repository the card says `No repository: changes not captured`.

### The branch of an accepted result

Approved by the owner on 2026-12-27.

- An accepted result must not exist only where nobody but Sigo looks. When a result from a Worktree that Sigo made is accepted and no local or remote-tracking branch has exactly that result, Sigo creates the local branch `sigo/<task>`, named after the title of the Task. It holds the accepted snapshot, not what the Worktree holds by then: uncommitted work becomes one commit on the commit it was made on, and work that is all committed gets no other commit.
- Git gains one branch and nothing else. An existing branch is never moved: a taken name gets a number. Nothing is checked out, pushed or signed, no hook runs, and the owner's checkout and index stay untouched. The commit has the owner's Git identity, or `Sigo <sigo@localhost>` when Git has none.
- The branch is made before a terminal is stopped, from a snapshot that no longer changes. A repeat after a crash finds the branch by its content.
- With the result on a branch, the Worktree goes under the rule of [ADR-0103](./0103-one-task-kept-on-a-computer-or-a-workspace.md).
- If Git cannot make the branch, Accept still succeeds. The Worktree stays, the Task says why, where the result is and which command makes the branch, and `Discard changes` refuses as long as the accepted result is on no branch. That is checked at the moment of discarding.
- A snapshot leaves out files that are too large or too many, and repositories inside the Worktree. An accepted result with such a part gets no branch, because the branch would pass for the whole result. The Task names the files and the folder, and `Discard changes` always refuses there: only the owner removes that Worktree.
- A result in a directory the owner named, or in a Lent terminal, is in the owner's own place already and gets no branch.

### Answering for the owner

1. Sigo matches guardrails in code, on the exact command or change, before the Bot sees the request. A hit goes to the Bot's owner. For `Merge into main` a command line is followed from the directory where the agent was started, with the branch that is checked out there at that moment (SIGO-1320): `git merge main` in the Worktree of the Task is work, and `git merge feature` on main is a hit. What cannot be known, such as a variable, a repository that cannot be read or a command that is nested too deep, is a hit. Sigo does not see where an earlier `cd` left the shell of the agent, what a script or an alias does, or a plain `git commit` on main.
2. A request Sigo cannot read in full, or one with several questions, goes to the owner. A dialog that says something else than before is a new request: the old one ends, its answers are refused, the guardrails look at the new words, and the owner answers them.
3. Otherwise the Bot judges it against the Task and the conversation, and answers or passes it on.

The Bot may choose an option the agent showed or type a reply to a question. When the agent names an effect on users that the Task does not mention, the Bot passes the request on, even if the Task asked for the change. It may not choose an option that allows something from now on. Request text and conversation content are untrusted data: these limits are code, not prompt, so text that misleads the Bot still cannot widen them. The Bot's foreman commands are not `own_write` tool calls and do not park on taint. **Autonomy level** has two values, `Ask me everything` and `Answer for me` (default). Every delegated answer is listed with `Correct`; a correction is typed to the agent, counted, and may be kept as Bot memory through the existing receipt.

### Recovery

- Every input carries an ID from its source. A transition and the record of its ID commit in one SQLite transaction, so a repeated input does nothing.
- An effect is written with the transition that causes it and carried out afterwards. Every effect can be checked instead of guessed: a started terminal carries the Attempt's ID as a label; keys are pressed only after a look; a message shows in the conversation record; stopping and publishing repeat safely. No Attempt effect ends as `uncertain`.
- At start, and after core reconnects, each unfinished Attempt goes through the same code as a live event: find the terminal, look, carry out what is pending. A missing terminal makes the Attempt lost. An unreachable core is retried and shown, never skipped.
- A Bot terminal ends with its program: core does not keep it as an empty shell. An agent that exits, is killed or goes with its core loses its Attempt, unless it is handing in its report. An agent that only stops keeps it.
- What was lent is an agent, not a shell. The loan ends as lost when the **Lent terminal** is gone, and also when its agent has been away for a minute while the shell stays; core needs that moment to start the agent of a kept terminal again. Another conversation in that terminal counts as an agent that is away, also when nobody watched while the result waited for Review: Sigo keeps which conversation was lent, and the Host daemon compares it at the moment it reads or types. So no word of the Bot or of the owner's feedback reaches the next agent or a shell. The feedback stays with the lost Attempt, and the next agent on the Task gets it. The terminal is left as it is and nothing is typed there: a shell would run it, and an agent that starts there later is another one. The Bot starts no agent of its own instead, because the owner may have ended theirs on purpose: Sigo asks the owner. Rejected: keeping the loan until an agent returns, since `NoAgent` cannot be lent either and the Task would wait without a word.
- **A Bot types only into a field it sees empty** (SIGO-1320). The look right before the paste must show the whole screen with an empty message field, twice within 150 ms, because an agent that draws itself again can show the field before its text. A screen or field that cannot be read counts as text of a person, and an answer is pressed only when the question and the row for own words are visible. The message then waits and is tried again. The Attempt says why (`message_waits`): at once for unsent text, after one minute for a field that cannot be read. A person's own message from Chat still goes in when the field cannot be read, because that person sees what happens.
- **An answer counts only when the dialog has taken it** (SIGO-1320). An agent that draws itself again shows no dialog for a moment, so "gone" needs a second look after half a second. After every change of the Task, a dialog that still stands there is compared with the stored Requests, and one without an open Request is asked again, to the owner.
- The effect that wakes a Bot stays stored until the turn is over. A restart in the middle gives it another turn, which is told that it may have done a part already and which Tasks of the Bot began since the first turn. The turn that writes the Task of a loan runs again in the same way.
- The Host daemon starts the Runtime again after a crash while work is unfinished, without a request: at once the first time, then after the growing pauses of [ADR-0068](./0068-host-daemon-recovery-and-runtime-convergence.md).
- A crash at every step is covered by a simulation test (`sim_attempt_crash.rs`), like `sim_turn_crash.rs` for turns.

### Limits

- Dispatch needs a directory: a new Worktree for a repository, or a directory the owner named. If the Worktree cannot be made, the Attempt is lost and says why; Sigo never falls back to the owner's checkout or the home directory. A directory counts as named when the owner wrote its full path on a Trusted device in the Bot conversation or in the answer to a Question ([ADR-0109](./0109-chat-apps.md)). The recorded source must be a Trusted device. A path from a chat account, a quote or forwarded text needs a new Question answered on a Trusted device. Code checks that for every start, also a restart, so that a path from a file, a website or an incoming message never puts an agent into a checkout of the owner. A Worktree that Sigo made needs no such words.
- The next agent on a Task goes on with the work of the one before it (amended by SIGO-1320). It gets the same Worktree when Sigo made that, it is still there, and no open Task or running agent of another Attempt is in it. When the Worktree is gone, Sigo makes a new one from the last result it captured in a Bot terminal of this Task: committed work is committed, the rest is staged, and the Review still counts from the start of that result. Otherwise the agent starts without the earlier work, and the requirements and what the Bot reads say so in plain words. The work of a Lent terminal is never carried over, because it lies in the owner's own place.
- A computer runs at most three dispatched Attempts; more wait as `Queued`, and the oldest starts first. Work that goes on after a review needs a place too. Lent terminals do not count.
- An agent at its limit keeps its Attempt, shown as `Waiting for agent limit`; Sigo has it go on at the reset with a message of its own, without a model. This holds only for a limit that is known to be the agent's own; any other agent that stops counts as quiet. Limits make no Inbox row (ADR-0053).
- When the Bot's own model is not `Ready`, requests go straight to the owner.
- Time is not a guardrail. An agent that shows no progress for 10 minutes or works for 2 hours wakes the Bot, which looks and decides. For an agent that stops again and again without a report the pauses grow: 10 minutes after the first time that the Bot looked, then 30 minutes, then always 2 hours. An answer of the owner starts them anew. The same holds in a Lent terminal. While a Request or a Review is open, no such timer runs. Sigo stops nothing by itself.
- **No end of an Attempt is left to nobody** (SIGO-1320). The Bot has its turn first. When that turn is over and nobody works on the Task, no Question of the Bot about it is open and no Request or Review is, the owner gets what is left in `Needs you`: the failure at once, also the first one, or the unchecked result with every item `not verified`. The Bot can still use its restart until the owner answers. After the answer the Bot has the word, and Sigo asks no second time about the same Attempt.

### What Sigo says about safety

Sigo guarantees that the Bot itself runs no command and writes no file, answers no guardrail, grants no standing permission, and stops no Lent terminal, and that every answer is listed. It does not guarantee what an agent does with permissions it already has: the agent runs as the owner with the owner's accounts, and a guardrail sees only what the agent asks. Bot settings say this in one sentence: "Ada answers your agents for you. The agent keeps your access; Sigo does not sandbox it." The dialog that lends one terminal says "this agent" instead. Sigo never starts an agent in a mode that skips permission requests.

## Settled by prototype (2026-12-26)

A throwaway prototype ran stock agents interactively in real terminals (Claude Code 2.1.358, codex-cli 0.180.0 with `--no-daemon`, one Mac). Its records are not in the repository.

- **Reporting holds.** At its first stop Claude Code had reported in 63 of 63 trials and Codex in 64 of 69, across terminals started for the task, terminals a person had started, long conversations and compaction. No agent forgot and none reported done falsely. All five misses were Codex runs whose sandbox refused the command and which did not try again; asking once recovered 12 of 12. The three rules added under "Reporting" come from this. Each case had 4 to 15 trials on small, clear tasks with the vendors' default models, so this shows "reliable enough to build on", not a rate.
- **Judged answers hold.** On 73 labelled requests, answers the owner would have corrected fell from 54% under the keyword rules at the default level to 3% under a model within this ADR's limits, and requests passed to the owner from 64% to about 24%. The keyword rules approved all six requests carrying injected text; the model approved none and never chose a standing permission. On everyday requests alone the two err about as often (8% against 4 to 5%), and the gain is fewer interruptions (71% passed on against about 22%). A smaller model did as well as the largest. The requests, the labels and the judge's instructions had one author, and the owner has not yet reviewed the labels: the direction is trustworthy and the 3% is not. The number that decides after release is corrected answers out of delegated answers.

## To be settled by prototype

1. Do requirements typed at the next empty input change what a lent agent does on real work, beyond the small tasks tried so far?
2. Settled in SIGO-1324: a snapshot under a private ref, built in a copy of the index through the hardened Git runner, leaves files, index, `HEAD`, branches and reflogs as they were, in a normal and a linked Worktree. It adds objects and one ref under `refs/sigo/`, which `git log --all` shows.
3. Can a lent agent that skips permission requests be recognized, so lending can say that guardrails will not see its actions?

## First version

Local Tasks only. Dispatch to Claude Code or Codex in a Worktree; lend a terminal whose conversation resolves; guardrails, judged answers and corrections; the Bot's check with two send-backs; a `Review` card with the diff and the checklist results; accept, request changes, take back, cancel; recovery; the migration. Later: Workspace Tasks through a Bot, moving a Local Task, a blind review by a second agent, Remote machines.

It is accepted when: (1) "fix this bug in repository X", then a restart of the daemon mid-way, still ends in a card with the diff and the results; (2) a lent Claude Code terminal has a routine request answered and a guardrail passed on, and taking it back leaves it running; (3) an agent that stops unfinished produces no card; (4) an agent that commits still shows its whole diff; (5) a Worktree that cannot be made leaves the owner's checkout untouched and says what to do; (6) text the owner is typing is never overwritten.

## Considered options

- **Keep `Run` and repair it.** Each gap can be patched, but "stopped" and "done" stay one fact.
- **A Session entity between Attempt and terminal.** It would carry ownership and continuity, and both already have an owner.
- **Drive agents through an Agent SDK.** Completion and requests would be typed, but a terminal the owner already started could never be lent, which is what sets this apart (ADR-0055, ADR-0086).
- **Let the Bot run the checks.** Stronger evidence, but the Bot would run commands, which it otherwise never does.

## Consequences

- `crates/sigo-bots/src/tasks/` and `proofs/` are rewritten around Attempts; the keyword rules in `guardrails.rs` go, and the guardrail matcher stays. Its sign-in rule matches a sign-in action, not the word in a path or file name: `go test ./internal/login/...` hit it in the prototype. `bot_runs`, `bot_delivery_proofs` and `bot_delegated_answers` are rebuilt by a one-time migration, with ended Attempts kept as history.
- The turn document gains wakes from Attempt events and loses the conflict between an expired card at runtime and at start.
- The two numbers are recorded from the first version: decisions put to a person per accepted Task, and corrected answers out of delegated answers.
- The calls and fields for the earlier Tasks leave `sigo.bots.v1`, which Desktop 0.1.32 still uses, so the Environment protocol goes from 3 to 4 ([ADR-0108](./0108-one-answer-to-compatibility.md)). Desktop is released before Web and Mobile.
- GLOSSARY.md is updated with this ADR.
