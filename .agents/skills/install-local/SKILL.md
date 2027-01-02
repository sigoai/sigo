---
name: install-local
description: Build Sigo Desktop and the `sigo` CLI from this checkout and install them on this Mac in place of the released ones, or go back to the release. Use when the user wants to use, try, or update to the latest local code in their daily Sigo.app without waiting for a CI release.
---

# Install a local build as the daily Sigo

Replaces `/Applications/Sigo.app`, the Host daemon, and `sigo` in the terminal (a symlink to the same runtime) with a build of this checkout, uncommitted changes included. Account, computers, Bots, and terminals stay. The version stays too: only a CI release raises it, and that release then replaces the local build through the normal update.

| Request                          | Command                                    |
| -------------------------------- | ------------------------------------------ |
| Build and install                | `pnpm install:local`                       |
| Build and check, install nothing | `pnpm install:local --build-only`          |
| What is installed, and its state | `pnpm install:local --status`              |
| Back to the release              | `pnpm install:local --restore`             |
| Back to the release and its data | `pnpm install:local --restore --with-data` |

For an isolated preview that leaves the daily Sigo alone, use [verify-desktop](../verify-desktop/SKILL.md). For a package to hand out, use [package-desktop](../package-desktop/SKILL.md).

## Before installing

- Install only when the user asks for it. It quits Sigo Desktop and restarts the Host daemon: phones and browsers disconnect for a moment, terminals continue in `herdr-core`. It waits for a running Bot turn first. A release whose `sigo status --json` has no `activity` cannot tell: the command stops, and only `--interrupt-bots` continues. Ask the user whether a Bot is working before you add it.
- Build what the user means. Report the branch and `git status`; do not pull, switch, or stash on your own. The command fetches and prints how many commits of `origin/main` the checkout lacks: when the user asked for the latest code and the number is not 0, tell them.
- Run it in the background. The first build compiles everything; later ones reuse `target/install-local`. Its output is only the steps; the build log is `.scratch/install-local.log`.
- The checkout has to stay as it is until the build ends. A change by another agent stops the install.
- `--restore --with-data` returns the databases to the moment before the first local build. Everything written since leaves the app (a copy stays in `~/.sigo-local/replaced-state-*`). Ask before running it.

## What protects the installed Sigo

1. The build is signed with the Developer ID identity of the installed app's team, because only a signed release may own the daily Host daemon ([ADR-0101](../../../docs/adr/0101-one-os-managed-daemon-that-follows-desktop.md)). It is not notarized and gets no archive, so never share it.
2. The migrations of the build run on a copy of the databases. A build that cannot read them changes nothing.
3. The replaced release and a snapshot of its databases go to `~/.sigo-local`.
4. When the new Host daemon does not serve, the previous app, runtime, and, if needed, databases come back.

## Report

An install and a restore end with the output of `--status`, which covers the app, its signature, the Host daemon, and `sigo` in the terminal. Report that, the missing `origin/main` commits, and what was not checked. Opening the app is not verification of a feature.

## Troubleshooting

| Symptom                                     | Next step                                                                                                            |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| App and Host daemon have different versions | Open Sigo once so that it updates its Host daemon, then run again                                                    |
| No Developer ID identity                    | The keychain needs the certificate of the installed app's team                                                       |
| `Operation not permitted` on `Sigo.app`     | System Settings > Privacy & Security > App Management: allow the terminal app                                        |
| This build cannot read your data            | A migration that a former local build applied has changed since. Restore with data, or build the commit that matches |
| Local build fails to talk to the Service    | `main` can be ahead of production. Restore the release, or wait for the deployment                                   |
