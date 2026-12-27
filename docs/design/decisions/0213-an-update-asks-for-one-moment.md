---
id: 0213
title: An update asks for one moment, and says what it is doing
group: Desktop (decided 2026-12-26)
date: 2026-12-26
---

# 0213 An update asks for one moment, and says what it is doing

## Background

The notice after an update was a bar over the whole top of the window. It lay on the window controls, stayed until someone closed it, and had a button in words to do so. "Check for updates" on the newest version changed nothing one could see. A restart froze the window while Sigo unpacked the new version, and a version that was too old sent people to a browser although Sigo can replace itself.

## Decision

- **Everything about an update is a notice at the bottom center** (rule M8), never a bar at the top. It waits until the main window has the focus, is said once for each version, and leaves after ten seconds. The Sigo menu, the menu bar item and Settings keep the action.
- **Three things are worth a notice**: Sigo is updated, a version is ready, and a version is available when it does not download by itself. A check, a download and a failure in the background are not.
- **A version that is too old keeps its notice** until it is replaced. Sigo gets the new version by itself, and the notice shows the next step: Update, busy, Restart. The download page is the way out only when Sigo cannot replace itself.
- **Settings has one row, with one action.** A check that finds nothing says "Up to date" beside the button. While Sigo checks, downloads, prepares or restarts, the row has words and no button, and its height stays. A failure names the step that failed and offers "Try again".
- **"Ready" means that only a restart is left.** The new version is unpacked and its signature is checked before it is offered, so Restart answers at once.
- **Restart in a menu restarts.** It does not open Settings first. A download does, because its progress is there.

## Rationale

P1: a notice that covers the window controls and waits to be closed takes more attention than its news is worth, and a button without an answer makes people press it again. P2: one state for each moment makes "ready with an error and still downloading" impossible to show.

The cost is that a failed install downloads the version again on the next try. That is rare, and an archive that did not install is not worth keeping.

## Superseded old decisions

None. The board `DeskUpdateComplete` already asked for the notice; the app did not follow it.

## Corresponding check rules

- `apps/desktop/src/updater/Updates.test.tsx`: the words of each step, the ten seconds, the wait for the focus, and the notice that stays.
- `sigo-native` `updater::tests`: no offer before an automatic download, one announcement for each version, and a failed install that is not repeated unasked.
- `sigo-native` `updater::install::tests`: a signed app is replaced only by the install, and a broken signature is refused before the version is offered.
