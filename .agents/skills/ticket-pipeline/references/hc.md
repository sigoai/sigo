# Dispatching Sessions via `hc`

> **Maintainer-only**: Reference for `ticket-pipeline` when running in a terminal environment without `start_session`.

When no desktop `start_session` tool is available, launch each child session as an independent process inside a `herdr-core` terminal using `hc run` (read `hc --skill` first). Use the orchestrator's runner and pass its active model at launch.

Key differences from desktop dispatch:

- **Launch on demand**: spawn the next ticket only after the previous one releases (no pre-launched queue loops).
- **Completion signal**: `hc wait` returns when the session leaves `working` (`done`, `blocked`, `error`, or exited). Lingering background processes keep status `working` (enforced by `close`'s leftover-process check).
- **Messaging**: use `hc send <session-name> "<message>"` instead of `SendMessage`.

## Launching a Child Session

Run the child from the implementation worktree root. Replace `<active-model>` with the model the orchestrator is currently using.

```sh
hc run --bg --json --name sigo-<n> --outlive-parent --label pipeline=SIGO-<p> --cwd "$PWD" \
  claude --model "<active-model>" --permission-mode auto -n "SIGO-<n> <ticket title>" \
  "/implement-ticket SIGO-<n> Start with \`start SIGO-<n> --here\`. Closing: stay strictly in scope; commit per commit skill without pushing; run pnpm check:full on the final tree; stop and report once close passes with all ✓."
```

- `--permission-mode auto` avoids stalling on routine permission prompts.
- `--outlive-parent` prevents child sessions from terminating if the orchestrator restarts.
- When authorized at the confirmation gate to make routine calls autonomously, append: `Do not pause to ask routine questions; make best-practice calls aligned with the spec and design boards, record any deviations in evidence, and stop once close passes with all ✓.`
- Always brace shell variables (`${ID}`) when interpolating next to punctuation or multibyte characters.
- Name the unified review-fix session `sigo-<p>-review` and launch it once `review.md` is written.

### `opencode` Runner

Use the orchestrator's active OpenCode model in `provider/model` format. Set `OPENCODE_CONFIG_CONTENT` inside the child command so OpenCode receives it.

```sh
hc run --bg --json --name sigo-<n> --outlive-parent --label pipeline=SIGO-<p> --cwd "$PWD" \
  env 'OPENCODE_CONFIG_CONTENT={"model":"<provider>/<active-model>"}' \
  opencode --auto --prompt "Implement Sigo ticket SIGO-<n> (<ticket title>). Read .agents/skills/implement-ticket/SKILL.md and AGENTS.md first and follow them strictly. Start with \`node tooling/ticket/cli.mjs start SIGO-<n> --here\` and close with \`node tooling/ticket/cli.mjs close SIGO-<n>\`. <closing and autonomy instructions>"
```

Record `session=sigo-<n> status=running` via `$T pipeline set`, then wait **from the primary checkout** (so the waiting shell is not flagged as a leftover process inside the implementation worktree):

```sh
while true; do r=$(hc wait sigo-<n> --timeout 1800 --json 2>&1)
  echo "$r" | grep -q '"reason":"timeout"' || { echo "$r"; break; }; done
```

## Reading Reports & Cleanup

```sh
hc read --lines 0 sigo-<n> | grep -v '^\s*$' | tail -60
```

After landing and `cleanup`, close pipeline terminals listed by `hc ls --label pipeline=SIGO-<p>` using `hc kill <name>`.
