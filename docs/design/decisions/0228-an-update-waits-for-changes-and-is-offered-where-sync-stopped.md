---
id: 0228
title: An update waits for changes that are not synced, and is offered where sync stopped
group: Desktop (decided 2026-12-28)
date: 2026-12-28
---

# 0228 An update waits for changes that are not synced, and is offered where sync stopped

## Background

A version of Sigo syncs only with a server of the same sync contract ([ADR-0090](../../adr/0090-versioned-workspace-sync-contract.md)). When they differed, the page said "Update required" and offered nothing to press. An update could also install while changes had not reached the server, and a newer version does not send those. When the server was the older side, the page still asked for an update that did not exist.

## Decision

- **The way out is where the problem is said.** The Workspace bar says it beside the pending changes, with one small gray button. An empty page says it in the body, with the filled button (rule M5). In a browser the button is `Reload`. On Desktop it is the next step of the updater of the app, and the words follow it: `Update`, "Downloading Sigo 0.2.0, 45%", `Restart`.
- **A restart waits for changes that can still sync.** It then happens by itself. Settings says "Waits until 3 changes are synced", and once Restart was pressed a notice stays with the same news. Both offer `Install anyway`. An update that nobody asked for never installs while changes wait.
- **Changes that can no longer sync hold nothing back.** The update is the only way on. Settings and the notice say that they can be copied after it.
- **A server that is older asks for nothing.** The page says "Your server is being updated", keeps taking changes, and goes on by itself.

## Rationale

P4: what a person wrote is not dropped by an update that nobody was asked about. P1: a message that names a problem names the next step, and a wait that ends by itself needs no second press. Waiting in `update-required` would be a deadlock, so it does not.

The cost is that a computer that stays offline with changes keeps its old version until someone chooses `Install anyway`.

## Superseded old decisions

None. It adds to 0213: "Restart in a menu restarts" now has one exception, and the notice says so.

## Corresponding check rules

- `apps/web/src/features/tasks/workspace-sync-problem.test.tsx`: the button and the words with and without Tasks, in a browser and on Desktop.
- `apps/desktop/src/updater/Updates.test.tsx`: the row in Settings and the notice.
- `sigo-desktop-updater` `tests`: what waits, what installs, and `Install anyway`.
- `contexts/workspaces/src/client/workspace-sync-upgrade.test.ts`: an older server is no reason to update, and sync goes on once it is updated.
