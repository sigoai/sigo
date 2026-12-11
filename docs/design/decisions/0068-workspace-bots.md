---
id: 0068
title: "Workspace Bots: shared identity, one computer binding, private conversation"
group: Workspace collaboration (decided 2026-12-06)
date: 2026-12-06
---

# 0068 Workspace Bots: shared identity, one computer binding, private conversation

> **Superseded 2026-12-06 by [ADR-0033](../../adr/0033-personal-accounts-and-boards.md).** Bots belong to one account and never change owner; cross-person binding and rebinding are removed. Owners add Bots to Workspaces, and delegation by others needs the owner's acceptance unless they turn on automatic acceptance per Workspace. Usage stays on the Bot owner's account. Kept: the conversation, memory, runs, and credentials are private to the owner, and teammates see only the Task timeline and published evidence.

> 2026-12-06, decided by the owner for SIGO-391: the Bot conversation stays private to the owner of the bound computer. Teammates work with the Bot through Tasks.

## Background

In [0049](./0049-bot-model.md) a Bot belonged to one user and had one conversation with that user. In SIGO-391 the Bot belongs to the Workspace and survives its creator leaving (SIGO-395, SIGO-398), but it still runs on one Environment, which belongs to one person. Shared private Bot conversations are out of scope, and private conversations, terminal streams, and credentials must stay inside the Environment.

## Decision

- **Shared versus private parts of a Bot**:
  - Shared, owned by the Workspace: name, avatar, `SOUL.md`, guardrail and delegated-answer level, the delegated Tasks, and published evidence.
  - Private, owned by the bound Environment: the conversation, `MEMORY.md`, delegated-answer records, runs, and credentials.
- **One active binding.** Bot settings show "Runs on Leen's MacBook" and the binding history. Admins can choose `Move to another computer…`.
- **Binding needs the computer owner's consent.** The Admin picks a member's computer. The Bot shows "Waiting for Mei to allow on Mei's Mac mini". Mei gets a `Needs you` row and a prompt on that computer: "Acme wants to run Ada on this computer", with `Allow` and `Don't allow`. The switch happens only after `Allow`.
- **Rebind with work running**: the move dialog warns "1 Task in progress will stop. You can retry it on the new computer." Stopped attempts stay in the Task timeline, attributed to the old computer.
- **What moves on rebind**:
  - To another computer of the same person: everything moves, as in [0054](./0054-cloud-environment-quota.md), including the conversation and `MEMORY.md`.
  - To another person's computer: only the shared parts move. The new owner starts a fresh conversation. The old conversation and `MEMORY.md` stay on the old computer.
- **Bots section and Bot pages by viewer**:
  - Owner of the bound computer: clicking the Bot opens the conversation, as today ([0050](./0050-bot-chat-and-cards.md), [0051](./0051-bot-home-and-sidebar.md)).
  - Everyone else: clicking opens the Bot home as a main-area page ([0064](./0064-workspace-boundary-and-sidebar.md)): large avatar, name, "Runs on Leen's MacBook" with the lock label, the "Tasks" tab (Tasks delegated to this Bot) and the "Materials" tab (published evidence only). There is no input box. The primary button is `Delegate a Task…`.
- **Delegation** happens from the Task (`Delegate…` in [0066](./0066-task-detail.md)) or the Bot home. The picker lists the Workspace's Bots with their computer and online state. An offline Bot can be chosen; the Task shows "Queued until MacBook is online".
- **Questions and guardrails** from a run go only to the bound computer's owner, in the conversation and their Inbox. Teammates see the execution line "Waiting on Leen" in the Task, without the question text.
- **Cloud time belongs to the Workspace.** "Plan and usage" moves into the Workspace settings group. The account row badge shows the current Workspace's plan. Running out of cloud time locks new funded work for that Workspace only; published evidence stays readable.

## Rationale

- Splitting shared identity from private runtime is the only way a Bot can outlive its creator while keeping the end-to-end boundary of [0049](./0049-bot-model.md).
- Consent on the target computer matches SIGO-391: Environment owners control execution independently of Workspace roles.
- A Bot home without an input box tells teammates plainly that the conversation is someone else's, instead of showing a chat they cannot use.
- Usage follows the Workspace because the Workspace pays (ADR-0034, to be written).

## Superseded old decisions

- [0049](./0049-bot-model.md): "a Bot has only one session" stays, but the session belongs to the owner of the bound computer, not to every user of the Bot.
- [0054](./0054-cloud-environment-quota.md): "usage is kept in the account" becomes usage kept in the Workspace, and the "Plan and usage" page moves from the account section of settings to the Workspace group.

## Corresponding check rules

Pending check: none yet; relies on design review. Boards: [`DeskBotChat`](../DeskBotChat.dc.html) (viewer axis to be added), Bot binding and rebind board (to be added), [`DeskPlanUsage`](../DeskPlanUsage.dc.html) (Workspace scope).
