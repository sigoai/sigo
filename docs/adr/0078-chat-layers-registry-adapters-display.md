---
status: accepted (amended by ADR-0102)
---

# Chat Layers: One Agent Registry, Adapters That Only Translate, One Display Layer

> Amended by [ADR-0102](./0102-one-chat-state-computed-by-the-host.md): the display layer runs once, in the Host daemon. `contexts/conversations/src/display` and the Detailed view are gone, and an adapter is a table of facts and four functions.

Date: 2026-12-16. Decided by the owner with [Decision 0150](../design/decisions/0150-chat-display-follows-the-claude-app.md); refines the `conversations` context of [ADR-0012](./0012-chat-view-from-agent-transcripts.md).

ADR-0012 normalizes every agent into one entry model, but the rules about what Chat shows had spread across three layers:

- Adapters hid or cut records.
- The shared mapping read Claude Code's tool names (`Write`, `TaskStop`, Monitor's `command`).
- The web client folded runs, hid finished work behind the live row, and moved the plan, while mobile did neither.

Which agents have Chat was decided by comparing ids in a dozen places. So the agents did not look the same in Chat, mobile drew a turn differently from web, and adding an agent meant touching files in every layer.

## Decision

Chat has four layers, and each knows only the one below it:

| Layer    | Where                                                                | Its job                                                                  |
| -------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Contract | `contexts/conversations/src/contract/`                               | The entry model (`entry.ts`) and the agent registry (`agents.ts`).       |
| Adapters | `contexts/conversations/src/server/agents/<agent>/`                  | Read one agent's records (transcript, rollout or ACP) and write entries. |
| Display  | `contexts/conversations/src/display/`                                | Decide what the stream shows: `toChatEntries` and its helpers.           |
| Clients  | `apps/web/src/ui/chat-*`, `apps/mobile/src/ui/patterns/chat-thread/` | Draw what the display layer returns.                                     |

- **The registry answers every "which agent" question.** `CHAT_AGENTS` has one entry per `status.app`, with:
  - its name and runtime;
  - its Chat source (`transcript`, `rollout`, `bridge` or `none`);
  - the hook Sigo launches it with;
  - a bridge agent's ACP command and supported versions;
  - flags for the agent behaviors Chat relies on (`handsBack`, `suggests`).

  Server routing, Host daemon launches, web and mobile call `chatAgent(app)`, `chatLaunch(runtime)` and `missingChatSource(app, launched)` instead of comparing ids.

- **Adapters translate and do not decide.**
  - An adapter writes everything its agent recorded that a person could want to see, in the shared entry model. It does not decide whether something shows. Size limits for the wire still apply.
  - When the shared layer needs a fact that only the agent's own name for a tool carries, the adapter records it as a field: `creates` (writes the whole file), `stops` (stops a background task), `script` (what a monitor runs).
  - Helpers more than one adapter needs live once in `server/agents/kit.ts`. No agent folder imports from another.
- **The display layer decides once, for every agent and client.**
  - `toChatEntries(entries, { live, view })` turns entries into the stream. It decides:
    - which runs fold;
    - which turn is finished and what its answer is;
    - the changes card, and Undo on the latest turn only;
    - what Normal and Detailed show;
    - that a retried error keeps only its latest attempt.
  - Its helpers:
    - `splitLiveRun` takes the run in progress out for the live row;
    - `chatToolGroupSummary` words a run's line;
    - `undoMessage` writes what Undo sends;
    - `chatStep` names the call in flight.
  - It is pure: no React, no I/O.
- **Clients draw.** A client does not add or remove entries or regroup them. It chooses only how an entry looks on its platform, and its own chrome around the stream (the task board, the background strip, the composer).

## Adding an Agent

1. Check the vendor's terms for third-party products ([ADR-0012](./0012-chat-view-from-agent-transcripts.md)); if they do not allow Sigo's path, stop.
2. Add its entry to `CHAT_AGENTS` (and its runtime to `ChatAgentRuntime`) and its mark to `apps/web/src/ui/agent-mark.tsx`. If the Create menu does not launch it yet, add its preset (`AGENT_PRESETS` in the layout contract, `PRESET_RUNTIMES` in Host daemon) and its runtime discovery (`@sigo/model-access`).
3. **An ACP agent** needs no adapter code: the Chat bridge drives any ACP agent from the entry's `acp` command, and `chatLaunch` makes the Create menu start it as a bridge terminal.
4. **An agent with its own transcript** gets a folder under `server/agents/<agent>/`:
   - a parser from its records to entries;
   - how a terminal finds its conversation (its process, or a hook Sigo launches it with);
   - a feed that follows the file;
   - optionally, its settings and permission requests.

   Route its source in `server/conversation-source.ts`.

5. Test the adapter with synthetic records shaped like the agent's real ones. The display layer and the clients need no change; if they seem to, the adapter is missing a field.

## Considered Options

- **Display rules in each client.** Rejected: web and mobile had already drifted, and every new rule had to be written twice.
- **Each adapter emitting display rows directly.** Rejected: every agent would reimplement folding and turn ends, and the Claude app's behavior would be copied per agent.
- **A plugin interface loaded at runtime for agents.** Rejected for now: the agents are few and ship with Sigo. A typed registry and a folder per agent give the same separation without a loader.

## Consequences

- Agents look the same in Chat: Codex and ACP agents get the changes card, error rows and folding Claude Code gets.
- A display rule changes in one module with one set of tests.
- Known leftovers, each a small follow-up:
  - Web still hides a background task's `done` notice ([Decision 0136](../design/decisions/0136-chat-background-strip.md)) in the client.
  - The Claude adapter still cuts a subagent's result to its first lines.
  - `server/transcript-tail.ts` defaults to the Claude parser, the one shared module that imports an agent's code.
- Mobile follows the display layer for what shows. Its working row still uses the pending request as `live`, not the agent's working state.
