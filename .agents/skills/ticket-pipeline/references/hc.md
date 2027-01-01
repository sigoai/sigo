# Dispatching Sessions via `hc`

Without `start_session`, run each session in a `herdr-core` terminal (read `hc --skill` first), with your own runner and model. Launch a Sub-task once it is ready, not before.

```sh
hc run --bg --json --name sigo-<n> --outlive-parent --label pipeline=SIGO-<p> --cwd "$PWD" \
  claude --model "<active-model>" --permission-mode auto -n "SIGO-<n> <title>" \
  "/ship-ticket SIGO-<n> Child session of SIGO-<p>. Work in the current checkout, commit without pushing, and stop after the report."
```

- When the maintainer let you decide routine questions, add: `Decide routine questions by the spec and the boards, and name each deviation in the report.`
- Brace shell variables (`${ID}`) next to punctuation or multibyte characters.
- Launch the session for review fixes as `sigo-<p>-review` once `review.md` is written.

For `opencode`, pass the model in `provider/model` form inside the child command. It has no slash command, so name the file:

```sh
hc run --bg --json --name sigo-<n> --outlive-parent --label pipeline=SIGO-<p> --cwd "$PWD" \
  env 'OPENCODE_CONFIG_CONTENT={"model":"<provider>/<active-model>"}' \
  opencode --auto --prompt "Follow .agents/skills/ship-ticket/SKILL.md for SIGO-<n>. Child session of SIGO-<p>. Work in the current checkout, commit without pushing, and stop after the report."
```

## Waiting, Reading, Cleaning Up

Wait from the primary checkout, so that your shell does not count as left behind in the worktree:

```sh
while true; do r=$(hc wait sigo-<n> --timeout 1800 --json 2>&1)
  echo "$r" | grep -q '"reason":"timeout"' || { echo "$r"; break; }; done
hc read --lines 0 sigo-<n> | grep -v '^\s*$' | tail -60
```

`hc send sigo-<n> "<message>"` reaches the session. After the merge, close the terminals of `hc ls --label pipeline=SIGO-<p>` with `hc kill <name>`.
