---
id: 0048
title: Add a remote machine from the desktop
group: Projects (decided 2026-12-03)
date: 2026-12-03
---

# 0048 Add a remote machine from the desktop

## Background

`hc machine add` can already add SSH machines on the command line, but the desktop has no entry point yet (SIGO-276, SIGO-279).

## Decision

- The entry is "Add remote machine…" in the sidebar's computer group header. Only the local owner sees it, on the local workbench. Trusted devices and phones have no such entry.
- The dialog offers two methods: choose from the Host entries in `~/.ssh/config` (searchable), or type `user@host[:port]` by hand. There is also a "Name" field, which defaults to the hostname. The custom `--via` command is not exposed in the UI.
- If the remote side has no hc installed or its version is too old, first state the install location and ask for confirmation, then "Install and add".
- Connection progress shows in four steps: connect SSH, check hc, install, link core. On failure, the reason is one of three kinds (authentication, timeout, version), with "Retry" and "Copy command" (the equivalent `hc machine add` command).

## Rationale

The main purpose is to lower the barrier to first-time setup. Advanced usage stays on the command line, and the UI does not expose arbitrary commands.

## Superseded old decisions

None.

## Corresponding check rules

Pending check: none yet. Board: DeskAddMachine.
