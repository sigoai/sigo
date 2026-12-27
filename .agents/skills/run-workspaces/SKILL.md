---
name: run-workspaces
description: Run Sigo Workspaces in a browser with `pnpm dev:workspace` - a local Service and the Web app with demo data, no Desktop, Host daemon, core, or Rust build. Use when developing, trying, measuring, or checking Tasks, Projects, Documents, Explainers, or Workspace settings, including scroll, motion, and 10,000-Task performance problems, or when the user asks to open a Workspace locally.
---

# Run Workspaces

`pnpm dev:workspace` starts the API and Relay Workers with their own D1, R2, and Durable Objects, a GitHub sign-in that always approves, and the Web app. Use [verify-web](../verify-web/SKILL.md) when a computer must be linked and [e2e](../e2e/SKILL.md) for repeatable regressions.

## Choose the environment

|       | `pnpm dev:workspace`                              | `pnpm dev:workspace --isolated`         |
| ----- | ------------------------------------------------- | --------------------------------------- |
| For   | Development                                       | Acceptance evidence and measurements    |
| Code  | Sources; follows edits                            | `dist` as built; does not follow edits  |
| Data  | `.scratch/dev/workspace/data`, kept between runs  | Temporary, deleted on exit              |
| Ports | The first free from 5183 (Web) and 8798 (Service) | Any free port                           |
| Count | One per worktree                                  | Any number, also beside the default one |

Switch to `--isolated` as soon as a result goes into a report. It refuses a `dist` that was not built from the checkout, so build first; Turbo skips what did not change:

```sh
VITE_SIGO_TEST_HOOKS=1 pnpm exec turbo run build --filter=@sigo/web --filter=@sigo/server --filter=@sigo/relay-worker
```

## Choose the data

Data is written only when there is none yet. After that nothing brings it back: a renamed or deleted demo Workspace stays that way.

- `--data demo` (default): **Acme Payments** with four people, and Projects, Tasks, Documents, and Explainers in every state.
- `--data empty`: no Workspace, for first-run and empty states.
- `--data large`: **Large Workspace** with 10,000 Tasks.
- `--reset`: delete this worktree's data first. Without it, `--data` is ignored when data exists, and the output says so. Ask before you reset data that you did not create.

When the data cannot be written, for example in the middle of an API change, the output shows why and the Service starts empty. Fix the cause and run again with `--reset`.

## Start it as an agent

Run it in the background without a browser and wait for `READY`, which takes about 5 seconds:

```sh
LOG=$(mktemp)
pnpm dev:workspace --no-open > "$LOG" 2>&1 &
RUN=$!
until grep -q '^READY ' "$LOG"; do
  kill -0 "$RUN" 2>/dev/null || { cat "$LOG"; break; }
  sleep 1
done
grep '^READY ' "$LOG"   # READY web=<page> service=<origin> data=<demo|empty|large|kept> pid=<pid>
```

- `data=` is what the Service holds: `kept` is data from an earlier run, and `empty` after a request for other data means that writing it failed.
- Open the whole `web=` address. An isolated page needs its `?service=`.
- Stop your own instance with `kill <pid>` from the `READY` line. When the command says that an instance already runs in this worktree, use that one or start an isolated one; do not stop it.

## Sign in

Click **Continue with GitHub**. The fake account is Ada Lovelace, who owns the seeded Workspace. The other people in the demo cannot sign in. The browser keeps the session per Service origin, so a kept port also keeps you signed in.

## What follows an edit

| Edit                                                                     | Effect                                                 |
| ------------------------------------------------------------------------ | ------------------------------------------------------ |
| `apps/web`, and contexts or packages that Web imports                    | Hot reload                                             |
| Worker sources, and contexts or packages that they bundle                | The Service restarts in a few seconds on the same data |
| A new D1 migration                                                       | The Service restarts and applies it                    |
| A D1 migration that was already applied                                  | Run again with `--reset`                               |
| Demo content or the environment (`tooling/tests/workspace-environment/`) | Run again; demo content also needs `--reset`           |

A failed rebuild leaves the old Service running and prints the error; fix it and save again.

## Look at scroll and motion

Specs run with reduced motion, which skips the animations that cause most of these defects. Screenshots at rest do not show them either.

1. Use a real browser with motion on. In Playwright, call `page.emulateMedia({ reducedMotion: "no-preference" })`.
2. Use `--data large`, and `--isolated` for numbers: Vite serves development code, and the default Service checks every row that it sends.
3. Scroll with the mouse wheel (`page.mouse.wheel`), not by setting `scrollTop`, so that hover and pointer handling run too.
4. Measure instead of judging by eye. In a `requestAnimationFrame` loop, record how far each row is drawn from its place, and divide the `ScriptDuration` of CDP `Performance.getMetrics` by the rows that scrolled past. `tooling/tests/workspace-task-scroll.spec.ts` does both.

## What it cannot show

No computer is linked, so there are no terminals, Bots, or Explainers made by an agent; the demo Explainers are uploaded by the seed. Use [verify-web](../verify-web/SKILL.md) for those in a browser and `pnpm dev:desktop` or [verify-desktop](../verify-desktop/SKILL.md) for Desktop. Real OAuth, email delivery, and Cloudflare itself need a deployment ([deploy](../deploy/SKILL.md)).
