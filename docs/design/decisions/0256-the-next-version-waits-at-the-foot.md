---
id: 0256
title: The next version of Sigo waits at the foot of the sidebar
group: Desktop (decided 2026-12-31)
date: 2026-12-31
---

# 0256 The next version of Sigo waits at the foot of the sidebar

> 2026-12-31, asked for by the owner, who chose the filled capsule on the boards.

## Background

Sigo downloads a new version by itself and says once, for ten seconds, that it is ready ([0213](./0213-an-update-asks-for-one-moment.md)). Who misses the notice finds the update only in Settings or in a menu. It installs by itself only while nobody uses Sigo, so a window that is always in use can keep an old version for days.

## Decision

The place is at the foot, left of Settings. It is empty while there is nothing to say.

- **Downloading and preparing: a 14px ring** that fills with the real progress. The tooltip has the version and the percent. A press opens Settings, where the same progress is in words.
- **Ready: a filled capsule, `Update`** (`fill-primary`). It stays until the version is installed. A press restarts Sigo without a question, because agents and terminals keep running. Changes that are not synced hold the restart as in [0228](./0228-an-update-waits-for-changes-and-is-offered-where-sync-stopped.md).
- **Available, when updates do not download by themselves: an arrow.** A press downloads, or opens the download page where Sigo cannot replace itself.
- **Nothing for a check, or for a failure that Sigo repeats by itself.** Settings says what failed. A download or an install that only the person can start again brings the arrow back, and its tooltip says what failed.
- **Nothing while a notice about the update stays**, because that notice has the action.
- **The notice stays as it is.** It says the news once; the foot keeps the action.

## Rationale

P1: the way to an update must not depend on ten seconds of attention. The capsule has a word because its press restarts the app, which an arrow would not say. It says `Update` and not `Restart`, because no sentence stands before it that says what the restart is for. It is filled because it is there only when one press is left to do. The cost is that it is as loud as the button of a card; an agent that needs an answer still has its red dot.

## Rejected alternatives

- **A green button.** Green is `Done` in the same sidebar.
- **A ring in many colors.** A download asks nothing of anybody.
- **A gray capsule.** It was drawn first, and is easy to miss on the dark sidebar.

## Not covered

- **A folded sidebar** hides the foot. The notice, the Sigo menu and Settings still have the update.
- **The browser** has no app to update.

## Superseded old decisions

- [0239](./0239-the-footer-has-tasks-and-settings.md): the foot has only two icons.
- [0213](./0213-an-update-asks-for-one-moment.md): a download shows only in Settings. It still has no notice.

## Corresponding check rules

- `apps/desktop/src/sidebar/DeskSidebar.update.test.tsx`: what stands at the foot in each state, what a press does, and that the notice that stays is the only one with the action.
