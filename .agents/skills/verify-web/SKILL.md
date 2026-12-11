---
name: verify-web
description: Verify Sigo browser changes against a real isolated `herdr-core` using Chromium/Playwright (or `ego-browser` when available), checking account access, terminal viewing/observation, attention-based takeover, input delivery, and PTY dimensions while capturing screenshots and PTY probe evidence. Use for Web or Host daemon browser verification; use `deploy` for production rollouts.
---

# Web Startup & Targeted Verification

Platform-neutral isolation rules, evidence fields, and browser trust boundaries live in [docs/agents/acceptance.md](../../../docs/agents/acceptance.md). This skill covers Sigo's Web startup facts, checkpoints, and failure diagnosis.

## Browser Tool Options

- **Standard open-source options (default for all contributors)**: any Chromium/Chrome browser driven interactively, or Playwright Chromium (`pnpm exec playwright test --headed` / interactive Playwright script).
- **Optional agent browser**: if `ego-browser` is available in your environment, you may use its task spaces, accessibility snapshots, screenshots, and CDP console capture.

## Scope & Boundaries

Use for:

- Verifying browser account access, viewing, attention-based takeover, input bytes, and PTY sizing.
- Capturing real browser evidence after modifying `apps/web` or Host daemon `/api/*` interactions.
- Reproducing browser-specific bugs (rendering stalls, takeover races, lost input, sizing mismatches).

Do not use for:

- Repeatable regression suites → use `e2e`.
- Exploratory bug hunting → use `dogfood`.
- Desktop shell, iOS, or Android → use `verify-desktop` / `verify-mobile`.
- Live production deploys (Cloudflare Worker, HTTPS static site, real OAuth) → use `deploy`.

## Startup Facts

- Keep development (`pnpm dev`) separate from verification. Verification always runs against a fresh isolated `herdr-core`, never the daily core or `--dev-core`.
- Hosted Web opens computers exclusively through an account service and relay. Host daemon's loopback listener separately serves the local workbench (`sigo open`, local-owner cookie required; loopback API requests without that cookie return 403).
- Local verification uses `tooling/tests/mobile-account-site.ts` (local Worker for accounts + relay, standalone static Web server serving `apps/web/dist`, local GitHub OAuth stub, and real Host daemon linked via `sigo login`). Build first:

  ```sh
  pnpm install --frozen-lockfile
  pnpm build:e2e
  ```

- Rebuild (`pnpm build:e2e`) and reload after Web edits; restart the site script after Host daemon or Worker edits. Never point `SIGO_STATE_DIR` at `~/.sigo`.

## 1. Launch Isolated Environment

Start the isolated core and `acceptance-probe` terminal per [docs/agents/acceptance.md](../../../docs/agents/acceptance.md):

```sh
ROOT=$(bash tooling/accept/isolated-core.sh up) && . "$ROOT/env.sh"
```

Wait for `$ROOT/probe.sock` to appear. Then start the local account service, static Web server, and linked Host daemon:

```sh
MOBILE_SERVICE_PORT=0 WEB_PORT=0 node tooling/tests/mobile-account-site.ts \
  > "$ROOT/site.log" 2>&1 &
SITE_PID=$!
until grep -q '^READY ' "$ROOT/site.log"; do
  kill -0 "$SITE_PID" 2>/dev/null || { cat "$ROOT/site.log"; break; }
  sleep 1
done
WEB=$(sed -n 's/^READY .* web=\([^ ]*\) .*/\1/p' "$ROOT/site.log")
HOST_DAEMON=$(sed -n 's/^READY .* host-daemon=\(.*\)$/\1/p' "$ROOT/site.log")
```

Quick health check:

```sh
curl -s -o /dev/null -w '%{http_code}\n' "$HOST_DAEMON/"          # 200: local workbench shell
curl -s -o /dev/null -w '%{http_code}\n' \
  -X POST -H "Origin: $HOST_DAEMON" -H 'Content-Type: application/json' \
  -d '{}' "$HOST_DAEMON/api/terminals"                             # 403: missing local-owner cookie
```

## 2. Sign In & Open Computer

Open `$WEB` in your browser (or `ego-browser` task space):

1. Click `Continue with GitHub` (stub authorizes immediately), returning to `/?service=...` where `My computers` lists this computer as online with latency.
2. Click `Open` → URL becomes `/computers/<environmentId>?service=...`. First access exchanges an account-signed grant automatically; wait for `acceptance-probe` to appear in the sidebar.
3. Reload the page and confirm `acceptance-probe` still loads via the stored device key without requesting another grant (`sigo devices` lists the browser as a new device pending confirmation).
4. Save screenshot `01-open.png`.

**Local workbench path** (no sign-in, local-owner identity per [ADR-0014](../../../docs/adr/0014-one-environment-service-per-computer.md)):

```sh
LOCAL_URL=$(node apps/host-daemon/dist/main.js open --print | tail -n 1)
```

Opening `$LOCAL_URL` exchanges the one-time token for a local-owner cookie and lands on `/computers/<environmentId>` without `?service=`. Two local tabs show `Another pane just typed` to each other, and trusted remote devices see `This computer`.

## 3. View & Attention-Based Takeover (Without Typing)

1. Open `acceptance-probe`. There is no takeover button and no `read-only` label; opening and focusing takes control at the pane's size ([ADR-0016](../../../docs/adr/0016-size-follows-attention.md)), updating probe `grid` while leaving `keys` empty.
2. Verify URL path `/computers/<environmentId>/terminals/<coreId>/<address>` (preserving `?service=`) survives reload.
3. Read probe JSON (`pid`, `grid`, `keys`).
4. Scroll locally without resizing or typing; re-read probe and confirm `pid`, `grid`, and `keys` are unchanged.
5. Save screenshot `02-observe.png`.

## 4. Takeover, Input & PTY Sizing

1. Record pre-input probe `{pid, grid, keys}`.
2. Focus the terminal viewport, press Enter to enter keyboard input mode (this mode switch must send zero bytes to PTY).
3. Type `A` + Enter and wait for probe `keys` to append `410d` (`pid` unchanged, `grid` matching pane).
4. Paste `你好` + Enter and confirm probe `keys` appends `e4bda0e5a5bd0d` (UTF-8 delivery; real OS IME composition must be verified separately so uncommitted candidate Enter sends zero bytes).
5. Press `Shift+Escape` to return to output navigation and confirm scrolling sends no bytes. Save probe snapshots and screenshots.

For alternating two-client input (two browsers with distinct viewports):

- Typing `B` + Enter in client 2 updates `grid` to client 2's dimensions, appends `420d`, and shows `<Device> just typed` / `<Device> just typed in this terminal` in client 1.
- Typing `C` + Enter in client 1 dismisses the banner, restores client 1's `grid`, and appends `430d` with `pid` unchanged.
- Direct `hc attach` CLI input continues to work without updating the browser's `<Device> just typed` banner.

Optional extended checks (mark `Unverified` if skipped): disconnect/reconnect (`Retry` / `Reconnect terminal` without auto-replaying unconfirmed input), device revocation (`Devices` page + `sigo devices restore`), and concurrent same-generation 409 takeover conflict.

## 5. Reading the Probe

```sh
python3 -c 'import socket,sys;s=socket.socket(socket.AF_UNIX);s.connect(sys.argv[1]);print(s.makefile().read())' "$ROOT/probe.sock"
```

Verify `pid` (unchanged), `grid` (`[cols, rows]`), and `keys` (lowercase hex). Never infer PTY input or dimensions from screenshots alone.

## 6. Evidence & Cleanup

Store evidence under `<primary-checkout>/.scratch/web-<topic>/` (`notes.md`, screenshots, `probe-*.json`, `site.log`, `probe-run.json`, `console.txt`) with absolute paths in your summary.

Tear down only this run's resources:

```sh
kill "$SITE_PID" 2>/dev/null || true
wait "$SITE_PID" 2>/dev/null || true
SERVICE=$(sed -n 's/^READY service=\([^ ]*\) .*/\1/p' "$ROOT/site.log")
for url in "$SERVICE" "$WEB" "$HOST_DAEMON"; do
  [ -n "$url" ] || continue
  curl -s -o /dev/null --max-time 2 "$url" && echo "still running: $url"
done
bash tooling/accept/isolated-core.sh down "$ROOT"
unset HOME HC_SESSION HC_SOCKET XDG_RUNTIME_DIR XDG_CONFIG_HOME \
  XDG_STATE_HOME XDG_DATA_HOME XDG_CACHE_HOME SIGO_STATE_DIR
```

## 7. Failure Diagnosis & Unverified Scope

- **No terminals shown**: verify `HC_SOCKET` was exported and `hc server` is running in `$ROOT`.
- **`site.log` missing `READY`**: run `pnpm build:e2e` first; check `HC_SOCKET` and writable temp `SIGO_STATE_DIR`.
- **`keys` unchanged after typing**: verify terminal input mode is active and check for takeover error alerts and probe `pid`.
- Explicitly mark unverified: live Cloudflare deployment, OS IME candidate composition (unless tested interactively with a real IME), desktop/mobile surfaces, and GUI-less environments.
