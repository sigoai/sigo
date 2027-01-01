# Known Failure Modes & Recovery

## Before the First Session in a New Worktree

| Missing                                                                                        | Fix                                                           |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Dependencies                                                                                   | `pnpm install --frozen-lockfile`                              |
| NSH CLI (desktop specs fail with `Unable to locate the nsh ... CLI executable`)                | Install `nsh` >= 0.10.1 on `PATH` or set `NSH_BIN`            |
| UTF-8 locale (`pod install` fails with `Unicode Normalization not appropriate for ASCII-8BIT`) | `export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8` in the iOS shell |
| Package `dist/` outputs (tooling tests fail resolving `packages/*/dist`)                       | `pnpm build`                                                  |

## While It Runs

| Symptom                                                         | Action                                                                                                                                                                      |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A session stopped without a report, and the Task says `Working` | Ask the session to report. When it is gone, a new one goes on with `sigo task start SIGO-<n> --take-over`                                                                   |
| `sigo task next` stops because the data is not current          | Run what it names. Dispatch nothing from an older answer                                                                                                                    |
| The report was sent, but the Task does not show it              | The computer is offline, or the Service refused it: `sigo workspace unsent` has the reason                                                                                  |
| A Sub-task is done but still holds others                       | It was moved by hand, or changes were requested. `sigo task view` says which; step 4 of the skill says what to do                                                           |
| `hc wait` stays `working` after the report                      | A process was left behind: run `worktree-manager.sh processes` in the worktree and have the session stop its own                                                            |
| A session asks to skip a failing check or pass `--no-verify`    | Refuse. It fixes the check, or reports the item as `not met`                                                                                                                |
| A waiting session never starts                                  | Send the message again                                                                                                                                                      |
| Metro port 8081 is busy                                         | Use `--port 809x`, and stop only processes you started                                                                                                                      |
| Two sessions need one simulator, emulator or display            | The locks of [acceptance.md](../../../../docs/agents/acceptance.md#code--device-ownership) decide. On a timeout use another device or wait, and release only your own token |
