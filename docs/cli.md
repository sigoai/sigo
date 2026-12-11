# Sigo CLI

Run `sigo --help` to see the commands, or `sigo COMMAND --help` for arguments and examples of usage. Bare `sigo` shows the local Host daemon and recorded account link without contacting the Service. `sigo status` verifies a linked account against the Service and records a confirmed unlink.

`sigo daemon run` serves the Local workbench in the foreground. It releases the state directory lock on SIGTERM or SIGINT. Existing service files using `sigo start` can continue to use that hidden alias. New service files should use `sigo daemon run`.

## Output contract

Every command, including help, accepts `--json`. Standard output then contains an object with `schemaVersion: 1` and a `type` discriminator. See the [published JSON Schema](./cli-output.schema.json). Generate it from the Zod contract with `pnpm --filter @sigo/cli schema:generate`.

`sigo daemon run --json` produces a `daemon_ready` record after checking core. The Host daemon then stays in the foreground. `sigo chat --json` emits newline-delimited `chat_output` records with terminal text, including any terminal control sequences, followed by `chat_exit` on normal completion. Usage and operational failures produce an `error` record with a code, a message, and next-step guidance. The `approval_required` code is reserved for operations awaiting Inbox approval. Their error records carry the Inbox Request ID.

Prompts, warnings, and device-code progress go to stderr. Human output is the default for both terminals and pipes. Human output honors `NO_COLOR` and uses `PAGER` (default `less`) only when both stdin and stdout are terminals and the output exceeds a screen. Set `PAGER` to an empty value to disable paging.

`sigo unlink`, `sigo devices revoke`, `sigo devices deny`, and `sigo devices approval off` ask for confirmation in a terminal and require `--yes` without one. Unlinking still requires confirming a Device code for the linked account. Match a pending device's verification code before using `sigo devices approve`. `--yes` cannot approve an Inbox Request.

## Exit codes

| Status | Error code          | Meaning                                                              |
| -----: | ------------------- | -------------------------------------------------------------------- |
|      0 |                     | Success                                                              |
|      1 | `failed`            | An operation failed                                                  |
|      2 | `usage`             | Invalid command, argument, configuration, or missing confirmation    |
|      3 | `sign_in_required`  | A valid account credential is required                               |
|      4 | `account_mismatch`  | The credential belongs to a different account from the Computer link |
|      5 | `computer_offline`  | A required Host daemon is offline                                    |
|      6 | `approval_required` | The operation is awaiting Inbox approval                             |

The Chat bridge preserves terminal signal exits (such as 130 for SIGINT). It reports an agent session failure with status 1.

## Build and startup verification

With Node 26 and Bun 1.4.5, run `pnpm build:e2e` to build the applications and the standalone CLI with test hooks. Use `pnpm build:cli` after a regular Web build to produce an executable for regular use. Use `pnpm build` and `node apps/cli/dist/main.js` for Node development.

CI runs the startup gate on `ubuntu-24.04`. It measures 30 serial launches of each of `sigo --help` and `sigo status` in fresh, unlinked state directories, with the executable on the runner's filesystem and the OS filesystem cache left in its normal state. The gate reports executable size plus the nearest-rank p50 and p95. It fails when either unrounded p50 exceeds 100 ms. Linked status can wait for the remote Service and is outside this local startup measurement.
