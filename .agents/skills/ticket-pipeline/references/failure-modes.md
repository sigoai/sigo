# Known Failure Modes & Recovery

> **Maintainer-only**: Troubleshooting reference for `ticket-pipeline`.

## Fresh Worktree Warm-Up

Resolve these before launching the first child session in a new worktree:

| Missing Prerequisite                                                                           | Fix                                                           |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Electron runtime (desktop specs fail with `Downloading Electron binary`)                       | `cd apps/desktop && node -p "require('electron')"`            |
| UTF-8 locale (`pod install` fails with `Unicode Normalization not appropriate for ASCII-8BIT`) | `export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8` in the iOS shell |
| Package `dist/` outputs (tooling tests fail resolving `packages/*/dist`)                       | `pnpm build`                                                  |

## Runtime Failure Modes

| Symptom                                                             | Action                                                                                           |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Child reports green, `audit` fails with `✗`                         | Send the `Follow-up:` block verbatim back and have it rerun `close` (idempotent)                 |
| `close` reports tree has not passed `pnpm check:full`               | Files changed after the check; commit final changes and rerun `pnpm check:full`                  |
| Metro port 8081 busy                                                | Use `--port 809x` and stop only processes you started                                            |
| Child asks to pass `--no-verify` or skip `pnpm check:full`          | Refuse; fix the failing gate or document as a deviation and pause                                |
| Queued session never starts                                         | Polling loop dropped; verify `pipeline ready` exits 0 and send an explicit release message       |
| Child pauses with a question                                        | Answer using repo best practices, or escalate pause conditions to the maintainer                 |
| `start_session` rejected on non-user turn                           | Note in report and launch on the next user turn                                                  |
| `hc` session reported done, but `hc wait` stays `working`           | Leftover background process in worktree; check `$T audit <ID>` for PIDs and have child stop them |
| Pipeline still says `waiting on earlier stage` after marking `skip` | Re-run `$T pipeline plan <PARENT>` so `skip` lifts the stage barrier                             |
| Primary checkout `pnpm check:full` fails after landing to `main`    | Check for untracked local files (e.g., `.claude/settings.local.json`) before debugging code      |
| Two sessions need Simulator or Electron concurrently                | Acquire `<git common dir>/ticket-pipeline/device.lock` per `ship-ticket`                         |
