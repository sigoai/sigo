# React Diagnostics Evaluation

Conclusion: **Do not wire `react-doctor` into `pnpm check`.** Its current signal-to-noise ratio does not outweigh false positives, existing errors, and added dependency overhead. Keep manual pinned invocation available and re-evaluate when the criteria below are met.

## Evaluation Environment

- Repository: Sigo (evaluated in an isolated worktree at baseline commit `16fb56b`)
- Tool: `react-doctor@0.9.23`, executed ephemerally via `pnpm dlx` without modifying `package.json` or lockfiles
- React: Web 19.2, Mobile 19.2.3 (React Compiler enabled on both)
- Commands:

```sh
pnpm dlx react-doctor@0.9.23 --no-telemetry --yes
pnpm dlx react-doctor@0.9.23 --no-telemetry --json --yes > /tmp/sigo-react-doctor.json
```

Result: scanned 24 files across `@sigo/web` and `@sigo/mobile` in ~2.8–3.7s; reported 26 diagnostics (8 errors, 18 warnings) across 8 files, exiting with code 1.

| Rule                                     | Count     | Assessment                                                                   |
| ---------------------------------------- | --------- | ---------------------------------------------------------------------------- |
| `react-hooks-js/todo` (Compiler bailout) | 7 error   | Real limitation: 6 `try/finally` blocks and 1 `for await`                    |
| `effect-needs-cleanup`                   | 1 error   | False positive: timer is cleared via `clearTimeout` in effect cleanup        |
| `no-high-complexity-react-function`      | 5 warning | Real maintainability signal, overly broad scope                              |
| `no-giant-component`                     | 2 warning | Real: client `TerminalObserver` exceeds 300 lines                            |
| `no-set-state-after-await-in-effect`     | 3 warning | False positive: every write checks `signal.aborted` first                    |
| `no-loading-flag-reset-outside-finally`  | 2 warning | 1 real (`terminal-reply.tsx` lacks `finally`), 1 false positive (in finally) |
| `async-await-in-loop`                    | 1 warning | False positive: intentionally serializes terminal byte writes                |
| `async-defer-await`                      | 1 warning | Real but low value: guard could run earlier                                  |
| `rerender-lazy-ref-init`                 | 1 warning | Real but low value: `useRef(Promise.resolve())` allocates per render         |
| `button-has-type`                        | 1 warning | False positive: button is intentionally a form submit button                 |
| `click-events-have-key-events`           | 1 warning | False positive: terminal capture click handler is not a focusable action     |
| `only-export-components`                 | 1 warning | Real but HMR style-only, not a behavioral bug                                |

At least 8 of 26 diagnostics conflicted with intentional, required repository patterns. The only high-value net-new signal was Compiler bailout detection, which belongs in a dedicated mobile async cleanup effort rather than a blocking lint gate.

## Representative Probe Verification

Verified with two temporary probe files (deleted after testing) against both ESLint and Oxlint (`1.95.0`):

| Temporary Probe                                                                                         | Result                                                                                   |
| ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Conditional `useState` inside `if` in `apps/web/src/`; importing `@sigo/access/server` from client code | `pnpm exec oxlint` reported 2 errors: `react(hooks)` and `sigo(boundaries)`, exit code 1 |

Both classes of real errors are already caught by `pnpm check`.

## Coverage Comparison vs. `pnpm check`

`pnpm check` already enforces:

- Type-aware `oxlint` (`--deny-warnings`): `correctness`, `suspicious`, `perf`, React hooks rules, React Compiler rules via `eslint-plugin-react-hooks`, and custom `sigo/boundaries` / design rules.
- `tooling/tests/boundaries.test.mjs`: cross-package `exports`, React-free layering, and blocking client imports of `/server`.
- `tsc --noEmit` across the root and all workspaces (`pnpm types:check`).
- Package builds and unit test suites.

What `react-doctor` covers beyond `pnpm check`:

- Silent React Compiler bailouts (`react-hooks-js/todo`) not flagged by `react-hooks/unsupported-syntax`.
- Component complexity/size and async-state heuristics.
- Minor accessibility/HMR style rules and supply-chain checks.

What `react-doctor` does **not** cover:

- Type errors, package boundaries, React-free layering, or build failures.
- Host daemon/core wire protocol, terminal byte ordering, PTY sizing, takeover generations, layout CAS, or browser E2E behavior.
- Native mobile views, OS IME input, screen readers, or device rotation.
- Non-React packages (`contexts/`, `packages/`, `apps/host-daemon`).

## Rationale for Not Integrating

1. **Immediate gate breakage**: 8 pre-existing errors would turn CI red unless mobile async code is refactored or suppressed with baselines.
2. **False positives on required patterns**: abort checks after `await`, serialized terminal writes, timer cleanup, and form submit buttons are all required by our coding standards.
3. **Dependency & maintenance footprint**: ephemeral execution pulls ~191 packages; adding it as a devDependency introduces lockfile churn, version drift, and telemetry policy overhead.
4. **Compiler bailouts are better addressed directly**: refactoring mobile `try/finally` and `for await` blocks should be tackled as a focused performance task.

## Pinned Manual Usage

Run only when investigating specific React performance or structural issues, using a pinned version with telemetry disabled:

```sh
pnpm dlx react-doctor@0.9.23 --no-telemetry --yes
```

To inspect a rule explanation inside an app directory:

```sh
cd apps/mobile
pnpm dlx react-doctor@0.9.23 why src/terminal-observer.tsx:194 --no-telemetry
```

Treat output as hints only: verify whether a diagnostic conflicts with intentional Sigo conventions before editing code. Do not report doctor scores or counts as acceptance criteria.

## Re-Evaluation Triggers

Re-evaluate integrating `react-doctor` when any of the following holds:

- Mobile Compiler bailouts are resolved, or React Compiler adds support for `try/finally` and `for await` inside component bodies.
- Client React surface grows significantly and existing hooks/type gates miss real defects.
- `react-doctor` accurately distinguishes abort guards, serialized I/O, and effect cleanup with substantially fewer false positives.
- Maintainers opt into a non-blocking, pinned, telemetry-free incremental CI check with baselines.
