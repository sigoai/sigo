---
name: verify-web
description: Verify Sigo browser changes (account sign-in, My computers, computer overview, live terminals and Bots, Workspaces, Explainers, settings, device confirmation, and invitation pages) against a local account service and a linked Host daemon on an isolated `herdr-core`, using Chromium/Playwright (or `ego-browser` when available) and capturing screenshots. Use for `apps/web` verification; use `verify-desktop` for Desktop terminal input and Desktop-embedded Web surfaces and `deploy` for production rollouts.
---

# Web Startup & Targeted Verification

Platform-neutral isolation rules, evidence fields, and browser trust boundaries live in [docs/agents/acceptance.md](../../../docs/agents/acceptance.md). This skill covers Sigo's Web startup facts, checkpoints, and failure diagnosis.

The Web workbench ([ADR-0098](../../../docs/adr/0098-web-workbench-through-the-relay.md)) opens in any signed-in browser. `/computers/<environmentId>` lists the running terminals, and each opens its live screen. The address `/computers/<environmentId>/terminals/<coreId>/<terminalId>` leads to the tab that shows the terminal (`/computers/<environmentId>/spaces/<coreId>/<spaceId>?tab=`, with the focused pane in the history state); a terminal that no Space shows stays at that address. It opens Observing; a click, a key or a paste takes control and sets the program's size to the pane. Chrome and Edge are supported. Desktop embeds a build without the workbench (`build:desktop`, `apps/web/dist-desktop`) at `sigo-app://web/`; verify that embedding with [verify-desktop](../verify-desktop/SKILL.md).

## Browser Tool Options

- **Standard open-source options (default for all contributors)**: any Chromium/Chrome browser driven interactively, or Playwright Chromium (`pnpm exec playwright test --headed` / interactive Playwright script).
- **Optional agent browser**: if `ego-browser` is available in your environment, you may use its task spaces, accessibility snapshots, screenshots, and CDP console capture.

## Scope & Boundaries

Use for:

- Account sign-in and sign-out, `My computers`, the computer overview, live terminals (observing and typing) and Bot pages, Workspaces, Explainers, settings pages, `/device` (confirming `sigo login`), `/join/<token>`, and `/desktop/connected`.
- Capturing real browser evidence after modifying `apps/web` routes, features, or UI.
- Reproducing browser-specific bugs (layout, focus, keyboard, offline and reconnect states).

Do not use for:

- Terminal takeover, input bytes, or PTY sizing on Desktop or Mobile → use `verify-desktop` / `verify-mobile`.
- Workspaces, Tasks, Projects, Documents, or Explainers without a linked computer → use [run-workspaces](../run-workspaces/SKILL.md) with `--isolated`.
- Repeatable regression suites → use `e2e`.
- Exploratory bug hunting → use `dogfood`.
- Live production deploys (Cloudflare Worker, HTTPS static site, real OAuth) → use `deploy`.

## Startup Facts

- Keep development (`pnpm dev`) separate from verification. Verification always runs against a fresh isolated `herdr-core`, never the daily core or `--dev-core`.
- Hosted Web reaches computers only through an account service and Relay.
- Local verification uses `tooling/tests/mobile-account-site.ts`: a local Worker for accounts and Relay, a static Web server, a local GitHub OAuth stub, and a real Host daemon linked via `sigo login`. Build first:

  ```sh
  pnpm install --frozen-lockfile
  pnpm build:e2e
  ```

- Rebuild (`pnpm build:e2e`) and reload after Web edits; restart the site script after Host daemon or Worker edits. Never point `SIGO_STATE_DIR` at your real state directory.

## 1. Launch Isolated Environment

Start the isolated core per [docs/agents/acceptance.md](../../../docs/agents/acceptance.md):

```sh
ROOT=$(bash tooling/accept/isolated-core.sh up) && . "$ROOT/env.sh"
```

Then start the local account service, static Web server, and linked Host daemon:

```sh
MOBILE_SERVICE_PORT=0 WEB_PORT=0 node tooling/tests/mobile-account-site.ts \
  > "$ROOT/site.log" 2>&1 &
SITE_PID=$!
until grep -q '^READY ' "$ROOT/site.log"; do
  kill -0 "$SITE_PID" 2>/dev/null || { cat "$ROOT/site.log"; break; }
  sleep 1
done
SERVICE=$(sed -n 's/^READY service=\([^ ]*\) .*/\1/p' "$ROOT/site.log")
WEB=$(sed -n 's/^READY .* web=\([^ ]*\) .*/\1/p' "$ROOT/site.log")
```

## 2. Sign In & My Computers

Open `$WEB` in your browser (or `ego-browser` task space):

1. Click `Continue with GitHub` (the stub authorizes immediately) and return to `/?service=...`, where `My computers` lists this computer as online.
2. Click the computer and confirm the URL becomes `/computers/<environmentId>?service=...`, the sidebar lists its Spaces under it, and the page shows its `Terminals` list. Start a terminal in the isolated core first (`hc run --bg --no-parent --no-notify --name demo <command>` after sourcing `env.sh`).
   Click it: the page says `Observing`, shows the existing history, and follows new output. Click the screen and type: `Observing` goes away and the program gets the keys. To see the bytes, run `python3 -c 'import os, tty; tty.setraw(0); [os.write(1, (b.hex(" ") + "\r\n").encode()) for b in iter(lambda: os.read(0, 4096), b"")]'` as the terminal's command.
3. Reload and confirm the page restores from the stored session without signing in again. Open the bare `$WEB` address in a new tab and confirm it returns to the last place.
4. Save screenshot `01-my-computers.png`.

## 3. Changed Surfaces

For each page the diff touches (Workspaces, Explainers, Bots, settings, `/device`, `/join/<token>`, `/desktop/connected`):

1. Drive the user path through visible controls, including at least one failure or empty state.
2. Confirm canonical copy (`Computer`, `Computer offline`, agent states from [GLOSSARY.md](../../../GLOSSARY.md)) and that every error names the next action.
3. Check keyboard focus order and screen-reader labels on new controls.
4. Save a screenshot per checkpoint and capture the console.

For offline behavior, stop the site script's Host daemon or the network and confirm the page shows the offline state without losing drafts, then restore and confirm it recovers without a reload.

## 4. Evidence & Cleanup

Store evidence under `<primary-checkout>/.scratch/web-<topic>/` (`notes.md`, screenshots, `site.log`, `console.txt`) with absolute paths in your summary.

Tear down only this run's resources:

```sh
kill "$SITE_PID" 2>/dev/null || true
wait "$SITE_PID" 2>/dev/null || true
for url in "$SERVICE" "$WEB"; do
  [ -n "$url" ] || continue
  curl -s -o /dev/null --max-time 2 "$url" && echo "still running: $url"
done
bash tooling/accept/isolated-core.sh down "$ROOT"
unset HOME HC_SESSION HC_SOCKET XDG_RUNTIME_DIR XDG_CONFIG_HOME \
  XDG_STATE_HOME XDG_DATA_HOME XDG_CACHE_HOME SIGO_STATE_DIR
```

## 5. Failure Diagnosis & Unverified Scope

- **`site.log` missing `READY`**: run `pnpm build:e2e` first; check `HC_SOCKET` and a writable temporary `SIGO_STATE_DIR`.
- **Computer shows offline**: check the Host daemon lines in `site.log` and that `sigo login` succeeded.
- Explicitly mark unverified: live Cloudflare deployment, Desktop-embedded Web surfaces, a real input method (automation only simulates composition), mobile surfaces, and GUI-less environments.
