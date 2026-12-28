# How other products model a Task, its Assignee and a supervising agent

Research date: 2026-12-28. Scope: about 25 products that run coding agents for a person or a team, read for the questions that [ADR-0114](../adr/0114-attempts-are-their-own-context.md) to [ADR-0118](../adr/0118-a-bot-from-the-first-use-and-trust-in-steps.md) decide: who a Task is assigned to, how a supervising agent keeps its context, who answers a working agent, and what happens after a person approves a result. Those ADRs are proposed, and this note records what they were compared against. It decides nothing.

## How it was read

| Mark      | Meaning                                                                                                                                                                                             |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local     | Read on this machine from the installed CLI and the guides it ships: Orca 1.4.316, Multica 0.17.2, Paseo 0.20.1, and the Paradev plugin                                                             |
| Docs      | Read on the vendor's documentation, repository or changelog by a research agent on 2026-12-28. The citations were not opened a second time, so a quote of them needs a check before it is relied on |
| Press     | Reported by the press only, with no vendor page that could be read                                                                                                                                  |
| Not found | Looked for and not documented. It does not mean the product lacks it                                                                                                                                |

Two documentation pages held text that told automated readers to call a search endpoint. It was not acted on.

## Findings

1. **One assignee field is the common shape.** Only Linear keeps a human assignee and a separate agent delegate.
2. **No product keeps one long conversation for all tasks.** A supervising agent, where one exists, has a conversation that receives reports, and each piece of work has a session of its own.
3. **An agent that answers for the person is rare and opt-in.** Sigo makes it the default of a Bot, behind Guardrails.
4. **Almost nobody has an agent check a result before the person sees it.**
5. **After approval a person merges.** Agents keep fixing the pull request. Two open-source orchestrators land the result themselves.
6. **A run or session is always its own object beside the issue,** and one issue has many.

## Who a task is assigned to

| Product                                          | Shape                                                                                                                                                                   | Source      |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Multica                                          | One assignee: a member, an agent or a squad. Assigning starts a run unless told not to                                                                                  | Local, Docs |
| GitHub Copilot                                   | The agent is picked in the Assignees of an issue, as third-party agents are                                                                                             | Docs        |
| Beads and Gas Town                               | One assignee. Claiming a bead sets the assignee and the status in one step                                                                                              | Docs        |
| Paperclip                                        | One assignee, with a lock so that two runs do not compete                                                                                                               | Docs        |
| Orca                                             | A bot item has one assignee, the person or another bot on the same host. A workspace has none                                                                           | Local, Docs |
| Vibe Kanban                                      | One assignee, a team member. The agent is chosen when a workspace starts                                                                                                | Docs        |
| Jira with Rovo                                   | The announcement calls the agent an assignee. The support page shows a separate agents picker beside a person. The exact field is not documented                        | Docs        |
| Linear                                           | A human assignee and a separate delegate. "issues can only be assigned to humans, and only delegated to agents" (Linear developer docs). The assignee stays responsible | Docs        |
| Symphony                                         | No assignee. An issue is worked when its state and labels say so                                                                                                        | Docs        |
| Conductor, Paseo, Emdash, Sculptor, Claude Squad | No task record, so no assignee. The unit is a workspace                                                                                                                 | Docs        |

Linear's reason for two fields is that an agent cannot be held accountable. Its agents are applications installed for a whole team and belong to no person. A Sigo Bot has exactly one owner, so the accountable person is known from the Bot. That difference is why ADR-0114 takes one field.

## How a supervising agent keeps its context

| Product        | Supervising agent                                   | Its context                                                                                                                                                                     | Source      |
| -------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Orca           | Bot: name, purpose, memory in a folder, automations | One new chat for each job, with the memory shared. A coordinator ends its turn and is woken by a report, a question or a stop                                                   | Local, Docs |
| Devin          | Bot, and a coordinator session over child sessions  | One chat for everything the Bot owns and one child session for each piece of work. The coordinator is woken when a child finishes or needs input                                | Docs        |
| Claude Code    | Project coordinator (beta); lead of an agent team   | The coordinator sees what threads report, and works from recent messages, recent threads and project memory, not its whole history. Teammates do not inherit the lead's history | Docs        |
| Factory        | Workstream orchestrator                             | Does no work itself, briefs each agent, and records each deliverable as a task                                                                                                  | Docs        |
| OpenHands      | Project coordinator (experimental)                  | One coordinator conversation and worker conversations, with files and memory of the project                                                                                     | Docs        |
| Amp            | Puck                                                | Several conversations, each with its own history                                                                                                                                | Docs        |
| Conductor      | Conductors (0.107.0, December 2026)                 | A long-running chat that starts and tracks workspaces. Memory is not documented                                                                                                 | Docs        |
| Gas Town       | Mayor, Witness, Deacon, Refinery                    | The Mayor is persistent. A worker hands off to a new session after each step                                                                                                    | Docs        |
| Paperclip      | CEO agent over an organization chart                | Sessions are resumed across runs where the adapter can                                                                                                                          | Docs        |
| Multica        | Squad leader, per issue                             | Routes and does not implement. Each trigger is a new run, which resumes the earlier session when it is still there                                                              | Local, Docs |
| Symphony       | A scheduler, not a model                            | Each run is rendered from a workflow file and the issue                                                                                                                         | Docs        |
| Paseo, Paradev | None fixed. Any agent may start and prompt others   | The parent keeps its own conversation, and reports return into it                                                                                                               | Local       |

Two shapes show in this table. Orca gives a Bot a chat for each job and shares the memory. Devin and Claude Projects give it one chat with its owner and a session for each piece of work. [ADR-0116](../adr/0116-work-on-a-task-is-answered-on-the-task.md) takes both: one main conversation, a conversation for each Task that is shown on the Task page, and conversations the owner starts. A working agent usually keeps its session for one issue (Multica, Linear and Paperclip resume it), and Sigo keeps the agent in the same Terminal and Conversation when work is sent back (ADR-0104). Symphony and Gas Town build a worker's context from the issue record every time; ADR-0116 keeps a conversation for the Task and treats the record as what decides.

## Who answers a working agent

| Product     | Rule                                                                                                                                                                                   | Source      |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Claude Code | A teammate's permission prompt shows in the lead session for the person. A message from the lead cannot answer it                                                                      | Docs        |
| Orca        | A worker asks its coordinator, which answers what follows from the task and asks the person for the rest. A permission prompt is a person's unless a setting lets coordinators approve | Local, Docs |
| Paseo       | An agent may answer a permission request of its own descendants only                                                                                                                   | Docs        |
| Codex       | Auto-review: a separate reviewer model answers approval requests, and the turn is interrupted after three denials in a row                                                             | Docs        |
| Factory     | Agents report blockers to the orchestrator and ask the person only what is the person's alone                                                                                          | Docs        |
| Devin       | Whether a Bot answers its child sessions is not documented. Child sessions can be approved automatically by a toggle                                                                   | Docs        |
| Multica     | An agent posts a question card on the issue that people answer                                                                                                                         | Local       |
| Symphony    | A run must not wait for a person at all                                                                                                                                                | Docs        |

Every product with several agents has a list of what waits for the person. The Bot of ADR-0104 answers for its owner by default (`Answer for me`) and never answers a Guardrail. Elsewhere an agent that answers is a setting a person turns on, or a narrow reviewer beside the orchestrator.

## Checking a result before a person reads it

Not documented for Orca, Devin, Conductor or the cloud agents. Multica's squad leader reads the reports of its members before it moves the parent issue to review, and the lead of a Claude agent team approves a teammate's plan. The Bot's check of ADR-0104, with two send-backs, has no close match.

## After a person approves

| Product                                    | What happens                                                                                                | Source |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | ------ |
| Claude Code, Cursor, Jules, Devin, Factory | The agent opens a pull request and keeps fixing failed checks and review comments. A person merges          | Docs   |
| GitHub Copilot                             | Pushes a branch, opens a pull request and asks the starter for review. Workflows need a person's approval   | Docs   |
| Orca                                       | A person merges from the app, with auto-merge and a merge queue. A bot merges only when asked               | Docs   |
| Symphony                                   | A person moves the issue to a merging state, and the agent then lands the pull request and closes the issue | Docs   |
| Gas Town                                   | The Refinery merges into the main branch after its checks. Workers never push there                         | Docs   |
| Claude Squad                               | Stops at commit and push                                                                                    | Docs   |

ADR-0117 is nearest to Symphony: a person's decision comes first, and the agent then lands the result. It differs in keeping the merge itself a Guardrail. Claude Code also names a landing state in its overview.

## Dependencies

Multica holds back an assigned issue while a blocker is unfinished and starts it when the blocker clears. Beads lists as ready only what has no open blocker, and Paperclip has blockers as well. An Orca orchestration task unblocks its dependents when it succeeds, also when its report lists problems. ADR-0115 waits until a person has accepted the blocker, which is stricter than Orca and trades work done overnight for never building on a result that is sent back.

## What teammates see

| Product        | Rule                                                                                                 | Source |
| -------------- | ---------------------------------------------------------------------------------------------------- | ------ |
| Multica        | Previews of tool input and output are uploaded and seen by teammates unless a setting restricts them | Docs   |
| GitHub Copilot | A cloud session is visible to anyone with access to the repository                                   | Docs   |
| Jira with Rovo | Output is seen only by who started it until that person saves it as a comment                        | Docs   |
| Devin          | A Bot is private by default, and people it is shared with read its conversation, memory and sessions | Docs   |

ADR-0115 stores nothing private on the Service, which is stricter than all four.

## One go at a task as its own object

Orca calls it a Dispatch, one attempt of a task on a terminal. Multica has a run, and Symphony a run attempt beside a live session. This matches the **Attempt** of ADR-0104 and its own context in ADR-0114.

## Sources

- Orca: the `orca` CLI and its bundled orchestration guide; [repository](https://github.com/stablyai/orca); `orca.dev/docs` pages on bots, orchestration, worktrees, review and mobile.
- Multica: the `multica` CLI; [repository](https://github.com/multica-ai/multica); `multica.ai/docs` pages on issues, assigning, agents, squads and runtimes.
- Paseo: the Paseo skill; [repository](https://github.com/getpaseo/paseo); `paseo.sh/docs`.
- Paradev, formerly Superset: its orchestrate skill; `docs.paradev.com`.
- Linear: `linear.app/developers/agents` and `linear.app/docs/agents-in-linear`.
- GitHub: the Copilot cloud agent pages on `docs.github.com`.
- Jira: `support.atlassian.com` on agents in work items, and the announcements on `atlassian.com/blog`.
- Symphony: [repository](https://github.com/openai/symphony) and its `SPEC.md`.
- Gas Town and Beads: [gastown](https://github.com/steveyegge/gastown) and [beads](https://github.com/steveyegge/beads), now under `gastownhall`.
- Paperclip: [repository](https://github.com/paperclipai/paperclip).
- Devin: `docs.devin.ai` pages on bots, advanced capabilities, memory and the integrations.
- Claude Code: `code.claude.com/docs` pages on agent teams, subagents and projects.
- Codex: `learn.chatgpt.com/docs` pages on cloud, subagents and auto-review.
- Cursor: `docs.grok.com/build` pages on cloud agents, automations and subagents.
- Factory: `docs.factory.com` pages on workstreams and delegations.
- Jules: `jules.google/docs`. OpenHands: `docs.openhands.dev`. Amp: `ampcode.com/manual`.
- Conductor: `conductor.build/docs` and its changelog. Vibe Kanban: [repository](https://github.com/BloopAI/vibe-kanban). Emdash: [repository](https://github.com/generalaction/emdash). Sculptor: [repository](https://github.com/imbue-ai/sculptor). Claude Squad: [repository](https://github.com/smtg-ai/claude-squad). Nimbalyst, formerly Crystal: `nimbalyst.com`.

## Not verified

- **Renames reported by the press only:** Cursor as Grok Build on 2026-11-30 (its documentation does redirect to `docs.grok.com`), and the Codex app merged into the ChatGPT desktop app on 2026-07-09.
- **Changes read on vendor pages by an agent and not opened again:** Vibe Kanban announced its shutdown on 2026-04-10; Conductor announced a wind-down in November 2026 and withdrew it; Crystal was replaced by Nimbalyst in February 2026.
- Whether an Orca Bot or a Devin Bot checks a worker's result before its owner reads it.
- Whether a Devin Bot answers the questions of its child sessions.
- How the Mayor of Gas Town keeps memory.
- Which issue state clears a blocker in Multica.
