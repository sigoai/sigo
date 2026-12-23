# Rules: words and marks

What holds **now** for every word, number and state mark on every platform. The [glossary](../../../GLOSSARY.md) owns the terms; decisions [0008](../decisions/0008-agent-status-colors.md), [0009](../decisions/0009-unread-bold-no-dot.md), [0164](../decisions/0164-settings-open-list-and-plain-copy.md) and [0178](../decisions/0178-one-dialog-and-plain-words.md) say why.

## The test

**Read it aloud to someone who has never used a terminal.** They should know what happened and what to press.

## State marks

| State            | Mark                            | Word          |
| ---------------- | ------------------------------- | ------------- |
| Needs you        | Red dot, `status-attention`     | `Needs you`   |
| In progress      | Gray spinner, `fg-subtle`       | `In progress` |
| Done, not opened | The name in 500 or 600          | `Done`        |
| Done, idle       | None                            | `Idle`        |
| Error            | The word itself in `danger`     | `Error`       |
| Offline          | None; the row turns `fg-subtle` | `Offline`     |

A computer whose version cannot work with this app looks like one that is offline, and its word is what to do: `Needs an update` when it is the old one, `Update Sigo` when this app is.

The status of a Task is something else: a circle in its own color, set by the Workspace. It is never used for an agent.

## Rules

| #   | Rule                                                                                                                                                                                                                                                | Check         |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| W1  | **No internal names**: not `core`, `socket`, `daemon`, `PTY`, `Relay`, `HEAD`, `checkout`, `hc`, a protocol or a file path that is not the person's own. Say what it is to the person: the computer, the terminal, the connection, the last commit. | `plain-words` |
| W2  | A state is said in one sentence: what happened, and only if it is not plain, what it means. `vps-tokyo is offline. Its agents keep running.`                                                                                                        |               |
| W3  | Normal is not said. Nothing reads `Online`, `Connected`, `Ready`, `Up to date` or `Secure` unless it was asked.                                                                                                                                     |               |
| W4  | Encryption is explained once, where a computer or phone is added. It is not repeated on cards, previews or lists.                                                                                                                                   |               |
| W5  | Buttons start with a verb and are at most three words. `…` only when more is asked before anything happens. No arrow after a label.                                                                                                                 |               |
| W6  | Sentence case. A short sentence of its own ends with a period; a label, a title and a button do not.                                                                                                                                                |               |
| W7  | Time is `now`, `4m`, `12m`, `1h`, `2d`, then `Dec 12`. In a sentence it is written out: `12 minutes ago`. Changes are `+38 −12`, with a real minus.                                                                                                 |               |
| W8  | A count matches the list it counts, on the same screen and on the ones before and after it.                                                                                                                                                         |               |
| W9  | Every board uses the same people, computers and work: see [sample data](./sample-data.md).                                                                                                                                                          | `sample-data` |

## Not settled

Nothing at the moment.
