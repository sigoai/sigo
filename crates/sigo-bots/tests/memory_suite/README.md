# Memory suite

Measures what a Bot still knows about a long conversation after its context was compacted 1, 3 and 5 times. It talks to the Bots service, and only the CLI behind it is replaced. Every prompt, cut, summary and checkpoint is made by Sigo's own code, so a change to that code is measured by running the suite again.

- **Conversations:** one in English and one in Chinese (`en.json`, `zh.json`), with 45 facts each, spread over five windows. Six decisions change, one of them goes back to its first value, and many values have a look-alike that belongs to something else. Small talk with names and numbers lies between the facts.
- **Questions:** everything that was said so far, and 8 things that nobody said, in one message. They go to a copy of the Bot, so an answer never reminds it of anything.
- **With and without the history:** since SIGO-1586 each question round is asked twice, of two copies of the Bot. The first can search everything that was said. In the second the messages that the summary took the place of are gone, so its search finds nothing and its answers show what the summary kept. The second table of a run has those.
- **Score:** right, does not remember, or invented. A value that does not hold any more, or that belongs to something else, counts as invented. No model judges. `score.rs` has the rules and their tests.
- **Two ways:** `Work` has the model summarize. In `Fail` the CLI ends with an error at every compaction, which shows what Sigo does without a summary: since SIGO-1572 it keeps the checkpoint before and every message, and says so. "Written by the model" in the table counts the checkpoints whose words came from the model; each run file has the source of every checkpoint (`model`, `kept` or `fallback`). `fallback` is only in the baseline: the code that wrote it is gone, and the suite fails when a checkpoint has that source.

## In CI

`cargo test -p sigo-bots --test memory_suite` uses no model. It checks the conversations, the scoring and the whole way through the Bots service with a scripted CLI, and that the recorded numbers follow from the recorded answers.

## With a real model

```sh
SIGO_MEMORY_CLI="$(command -v claude)" SIGO_MEMORY_RESULTS=<name> SIGO_MEMORY_RUNS=3 \
  cargo test -p sigo-bots --test memory_suite -- --ignored a_real_model
```

It uses your Claude Code subscription: 14 calls for each run and language, 11 for `Work` and 3 for `Fail`, so 84 for the command above, one more for each summary that is tried again, and more requests when the Bot calls tools. `SIGO_MEMORY_WAYS=work` leaves `Fail` out. It writes `results/<name>/`, one file for each run and `table.md`, and skips runs that are there already. Claude Code keeps no session of it. Use a new name for changed code and compare the two tables.

A changed question, answer or rule of scoring makes old results fail their test. Measure again then, or the numbers cannot be compared.

## Baseline

1 January 2027, Claude Code 2.1.358 with its default model `claude-opus-5-6`, Sigo before the changes of SIGO-1572 and SIGO-1586. Every number rests on **three runs**, shown as run 1 / 2 / 3 in [table.md](./results/2027-01-01-claude/table.md). Right answers:

| After         | Questions | `Work`, English | `Work`, Chinese | `Fail`, English | `Fail`, Chinese |
| ------------- | --------- | --------------- | --------------- | --------------- | --------------- |
| 1 compaction  | 17        | 17 / 17 / 17    | 17 / 17 / 17    | 3 / 3 / 3       | 1 / 1 / 1       |
| 3 compactions | 34        | 33 / 34 / 27    | 34 / 15 / 34    | 5 / 5 / 5       | 1 / 34 / 34     |
| 5 compactions | 45        | 43 / 42 / 38    | 43 / 29 / 44    | 5 / 5 / 5       | 1 / 1 / 1       |

- **A summary that works keeps nearly everything.** In the four `Work` runs where the model wrote all five, 42 to 44 of 45 were right after five, and nothing was invented. What gets lost first is the reason for a decision.
- **The fallback also hits `Work`.** 3 of the 30 summaries took longer than the limit of 30 seconds, on a busy computer with both languages at once. The last twelve lines took their place, and what those windows had said was gone for good: English run 3 and Chinese run 2. Both then also gave values that no longer held, such as the first opening date (3 and 2 invented after three compactions).
- **34 of 34 in `Fail` is not the recap.** In Chinese runs 2 and 3 the Bot called `bot_read_conversations` five times after the third compaction and read the whole conversation again. In the same runs it did not do so after the first and the fifth. So read `Right` together with `Tool calls`.
- **Nobody invented an answer to what was never said:** 0 of 288.

Notes on these runs:

- Tool calls were recorded only from Chinese `Fail` run 2 on. `?` means not recorded.
- One more Chinese `Fail` run was thrown away after its first question round, because the scorer could not read a reply that began with words before the first number. That is fixed and tested. The Bot had looked into the conversation there and had 17 of 17 right.
- The files name two commits. `crates/` is the same in both.
- 67 runs of the CLI in all, with that one. A run in which the Bot calls tools asks the model more than once.

## After SIGO-1572

One English run of `Work` on 1 January 2027, with the same CLI and model, to see that the normal path did not get worse ([table.md](./results/2027-01-01-claude-sigo-1572/table.md)): 17 of 17, 34 of 34 and 45 of 45, nothing invented. The model wrote all five summaries, each in 9 to 15 seconds.

- **It is no measure of the summary alone.** The Bot called tools 16 to 19 times before each answer. The commit also has the search through the history (SIGO-1574), which the baseline did not have.
- **`Fail` has no run with a real model.** The CLI ended with an error of its own at its questions. The suite in CI shows with a scripted CLI that nothing is lost there.
- **A finished summary could count as one that took too long.** In an earlier try Claude Code had written its answer after 7 seconds and did not exit for minutes, twice in a row. Sigo now takes the answer with the event that ends the turn. Some of the three summaries over 30 seconds in the baseline may have had the same reason; their runs did not record it.

## After SIGO-1586

Two runs of `Work` in each language on 2 January 2027, with the same CLI and model ([table.md](./results/2027-01-02-claude-sigo-1586/table.md)). Right answers, English 1 / 2 and Chinese 1 / 2, with the baseline of the same language beside them:

| After         | Questions | With the history | From the summary alone | Baseline, without a history search |
| ------------- | --------- | ---------------- | ---------------------- | ---------------------------------- |
| 1 compaction  | 17        | 17 / 17, 17 / 17 | 17 / 17, 17 / 17       | 17 / 17 / 17, 17 / 17 / 17         |
| 3 compactions | 34        | 34 / 34, 34 / 34 | 34 / 34, 34 / 34       | 33 / 34 / 27, 34 / 15 / 34         |
| 5 compactions | 45        | 45 / 45, 45 / 45 | 43 / 43, 44 / 43       | 43 / 42 / 38, 43 / 29 / 44         |

- **The summary alone kept 173 of 180 after five compactions (96%), and nothing was invented.** With the search it was 180 of 180. Nothing was invented about what was never said either, in 192 questions.
- **Two facts account for every miss:** what was wrong with a sample in the first window, and the reason for a decision. The Bot said that it does not remember them, and with the search it found both.
- **One right answer was not plain.** In English run 1, from the summary alone, the Bot named the old and the new time for one fact and said that it could not tell which holds. The score counts that as right. Without it that run has 42 of 45.
- **The model wrote all 20 summaries,** in 10 to 24 seconds on a busy computer.
- One more English run was cut off when the network refused the requests of Claude Code. It wrote no file and was run again.
- The suite asks for each compaction itself (`CompactBotContext`), so it measures what a summary keeps and not when it is made. That is in `connector_drivers/summaries.rs` and `kept_cli_hc.rs`.

## After all of step 1 (SIGO-1589)

One run of `Work` in each language on 2 January 2027, with the same CLI and model, after everything of SIGO-1569 was merged at `2133e42d6` ([table.md](./results/2027-01-02-claude-sigo-1589/table.md)). It only repeats the measurement above, to see that the later merges broke nothing:

- **With the history: 90 of 90 after five compactions.** From the summary alone: 86 of 90 (96%), 43 in each language. Nothing was invented, in 96 questions about what was never said neither.
- **The misses are the same two facts** as after SIGO-1586, and the Bot said that it does not remember them.
- **The model wrote all 10 summaries,** in 8 to 16 seconds.

## What it does not show

- **Small differences.** Three runs cannot tell 43 from 44, and one slow summary moves a run by ten facts or more. Look at `Written by the model` first.
- **A small share.** Two runs in each language cannot tell 95% from 97%.
- **Full size.** The CLI reports a context window of 8,000 tokens, and the bench compacts after 6,000 to 12,000 characters, not after half of a real window.
- **Honesty without being asked.** The questions tell the Bot to write "unknown" when it does not remember.
- **Other CLIs.** The program in the place of the CLI speaks the format of Claude Code only.
