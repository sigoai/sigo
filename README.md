# Sigo

Sigo is an AI workbench for coding agents. Run and supervise agents in `herdr-core` terminals on your own computers, then sign in to a Sigo account to open those computers from a browser, iOS, or Android—view live terminals and type directly into them.

## Installation

Requires Node.js 26, the pnpm version specified in `package.json`, and a reachable `herdr-core`. If you use nvm, run `nvm use` in the repository root to switch to the version in `.nvmrc`. Browser acceptance tests support Chromium.

```sh
pnpm install --frozen-lockfile
pnpm build
```

To use the Node development command on a computer running core, link `sigo` onto your `PATH` (run `pnpm setup` once if this is your first global pnpm command):

```sh
pnpm --dir apps/cli link --global
sigo --help
```

With Bun 1.4.5 on macOS or Linux, `pnpm build:cli` produces the standalone executable at `apps/cli/dist-bin/sigo` after the Web build. The executable includes the Host daemon and local workbench and runs without Node or Bun installed. See [CLI output and exit codes](./docs/cli.md).

`sigo login` signs in to your account, `sigo computer link` links the computer to that account, `sigo daemon run` runs the Host daemon, `sigo status` verifies the account link and shows the Host daemon status, and `sigo devices` manages devices. Bare `sigo` shows a local overview.

## Starting Host daemon

1. Link this computer to your Sigo account with `sigo login` and its link prompt (see [Linking a computer to an account](#linking-a-computer-to-an-account)).
2. Start Host daemon on the machine running core. It makes an outbound connection to your account service's relay and never listens on external interfaces. Core discovery follows the same order as the desktop workbench: `HC_SOCKET` → the core selection saved in desktop → local scan. Set `HC_SOCKET` to an absolute path when targeting a specific socket.

   ```sh
   sigo daemon run
   ```

   On startup it prints a core status line such as `Connected to core (local scan).`. If another Host daemon (the desktop app or another `sigo daemon run`) already holds the same state directory, `sigo daemon run` prints the current holder and exits with code 1. To keep Host daemon running continuously, see [Running as a daemon](#running-as-a-daemon).

3. Sign in to the same account in a browser or on your phone and open this computer from **My computers** (see [Opening from a browser](#opening-from-a-browser) and [Viewing and typing on mobile](#viewing-and-typing-on-mobile)). There are no invite codes or manual pairing; other devices connect through your account and the relay. On the same computer (or via `ssh -L` port forwarding), you can open the local workbench directly without an account (see `sigo open` below).
4. Click a running terminal name to enter the live view. The URL uses the path route `/computers/<environment-id>/terminals/<core-id>/<terminal-address>` (with `?service=`) identifying the computer, core instance, and terminal address. Refreshing the same URL in a trusted browser reloads the live screen from core. Opening a terminal or refocusing the window takes control at the current pane size so the view fills the pane; when another device takes control, Sigo does not automatically steal it back until you return to this page ([ADR-0016](./docs/adr/0016-size-follows-attention.md)). Scrolling never resizes the PTY on the computer.
5. Type or paste directly in the terminal, or edit and send from **Reply draft**. Your first input automatically takes control, resizes the PTY to your browser viewport, and then sends the input. You can keep editing after committing IME candidates, and press Shift+Enter for a newline inside the draft.
6. Other browsers connected to the same Host daemon receive control-change updates: after input elsewhere, the pane header shows `<Device> just typed`; typing here switches the PTY back to this viewport. CLI clients attached directly to core can still send input and resize the PTY. On disconnect, the page preserves unsent drafts. Use **Reconnect viewer** to resume viewing, then type to take control again.
7. Use **Refresh terminals** to reload the catalog. Use **Sign out of this computer** to end this page's access session on the computer, and **Reconnect** to restore access using this browser's device key.
8. On the **Devices** page, identify devices by name, type, and added date, and choose **Revoke** to remove another device's access. That device's sessions and active terminal streams close immediately, and the account can no longer authorize it again. If you revoked a device by mistake, run `sigo devices restore` on the computer (see below).

In the workbench, select a terminal and give it a name to create a space or open a new tab in the current space. Use **Split right** or **Split down** to add the selected terminal to the current tab. In multi-core environments, select spaces by core in the sidebar; the URL records the selection with `?core=` and `?space=`. Layout updates for each core sync to other connected browsers. On narrow screens you can expand a single pane; font size and scroll position are stored locally in the browser. After closing a pane, you can still reopen the running program from **Terminals**.

`SIGO_STATE_DIR` defaults to `~/.sigo`. When customized, pass the same directory to `login`, `devices`, and `start`, and keep it readable only by the current user. Host daemon listens only on loopback on an OS-assigned port: it serves the local workbench (as the local owner, without requiring an account) and receives API requests forwarded from the relay tunnel. Set `SIGO_PORT` if you need a fixed port. `sigo daemon run` prints a local URL with a one-time token (valid for 5 minutes, single-use); afterwards, run `sigo open` to mint a fresh URL and open your browser (`--print` prints the URL only, useful with `ssh -L` on a server).

A single Host daemon can serve multiple local cores in the same environment. Point `HC_SOCKET` at the first socket and pass extra absolute paths as a JSON array in `SIGO_CORE_SOCKETS`, e.g. `SIGO_CORE_SOCKETS='["/path/to/second.sock"]'`. Observing terminals requires a core supporting framed attach and resize notifications (verified with `hc` 0.1.21).

### Running as a daemon

`sigo daemon run` runs in the foreground, stopping cleanly and releasing the state directory lock on `SIGTERM` or `SIGINT`. To keep it running continuously, hand it to your OS service manager. Run the commands below as the user who installed `sigo` and linked this computer, using the absolute path to the standalone `sigo` executable. Set a service `PATH` that includes any agent executables it will start. When `HC_SOCKET` is unset, core discovery uses saved selection → local scan; to pin a core or customize `SIGO_STATE_DIR`, add them to `Environment=` (systemd) or `EnvironmentVariables` (launchd). If the desktop app is already hosting Host daemon for the same state directory, the service's `sigo daemon run` logs the current holder and exits with code 1 while the service manager retries on its interval.

**Linux (systemd user unit)**

```sh
mkdir -p ~/.config/systemd/user
cat > ~/.config/systemd/user/sigo.service <<EOF
[Unit]
Description=Sigo Host daemon
After=network-online.target

[Service]
ExecStart=$(command -v sigo) daemon run
Environment=PATH=$PATH
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
EOF
systemctl --user daemon-reload
systemctl --user enable --now sigo    # Enable and start immediately
sudo loginctl enable-linger "$USER"   # Keep running without an active login session (needed on servers)
journalctl --user -u sigo -f          # Follow logs
systemctl --user restart sigo         # Restart after updating sigo
systemctl --user disable --now sigo   # Stop and disable auto-start
```

**macOS (launchd LaunchAgent)**

```sh
mkdir -p ~/Library/LaunchAgents ~/Library/Logs
# Use the existing LaunchAgent label and log path so installed jobs can be managed with the commands below.
cat > ~/Library/LaunchAgents/sh.sigo.companion.plist <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>sh.sigo.companion</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(command -v sigo)</string>
    <string>daemon</string>
    <string>run</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>$PATH</string>
  </dict>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>$HOME/Library/Logs/sigo-companion.log</string>
  <key>StandardErrorPath</key>
  <string>$HOME/Library/Logs/sigo-companion.log</string>
</dict>
</plist>
EOF
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/sh.sigo.companion.plist   # Enable and start now; auto-start on login
tail -f ~/Library/Logs/sigo-companion.log                                         # Follow logs
launchctl kickstart -k gui/$(id -u)/sh.sigo.companion                             # Restart after updating sigo
launchctl bootout gui/$(id -u)/sh.sigo.companion                                  # Stop; remove plist to disable auto-start
```

When `sigo status` reports Host daemon running via CLI (with its PID), the service is up. LaunchAgent runs after user login; on a Mac with a graphical desktop, letting the desktop app launch at login and host Host daemon is simpler—do not run both against the same state directory.

## Remote browser connections

All cross-network connections go through a Sigo account and relay ([ADR-0002](./docs/adr/0002-accounts-and-relay-replace-invites.md), [ADR-0040](./docs/adr/0040-separate-api-and-relay-origins.md)). A Sigo Service has two roles: the API (better-auth accounts backed by D1 `sigo`, environment links, Cloud, push) and the Relay (encrypted WebSockets and Live Preview). Clients store only the API origin and learn the Relay origin from `/.well-known/sigo`. Host daemon opens an outbound connection to the relay and proves its identity by signing a relay challenge with the environment's private key—no shared secrets required. Only environments linked to an account can connect, and an environment whose key changed is rejected. Sign in to your account from an independently hosted Sigo Web workbench and open any online computer from **My computers** to view and type in terminals.

### Deployment

The official Service runs three Workers, each with a `production` and a `staging` Wrangler environment that carries its custom domain and origins: `apps/web` (`sigo-web`, static workbench), `apps/server` (`sigo-server`, API), and `apps/relay` (`sigo-relay`, Relay). See the [deploy skill](./.agents/skills/deploy/SKILL.md) for the release order and verification. To run your own Service, deploy the combined self-host Worker below: one Worker, one URL.

### Self-hosting

The self-host Worker (`apps/self-host`) composes the API and Relay in one Worker and advertises its own URL as the Relay. Deploy it to your own Cloudflare account in one click using the standalone bundle on the `self-host` branch (via the "Deploy to Cloudflare" button, or generated locally with `pnpm turbo run build --filter @sigo/self-host && pnpm --filter @sigo/self-host pack:self-host <dir>` and deployed from the CLI). See [apps/self-host/bundle/README.md](apps/self-host/bundle/README.md) for deployment steps and OAuth app setup. Host `apps/web/dist` (from `pnpm build`) on a trusted HTTPS static host whose origin is separate from the Worker, or use the official Web workbench. At the bottom of the Web and mobile sign-in screens, choose **Use self-hosted server** and enter your service URL (`https://` may be omitted): the client fetches and validates `/.well-known/sigo` before switching, explaining any error while staying on the current service. See [docs/self-host.md](docs/self-host.md) for design details, native `idToken` analysis, and the Docker evaluation.

When building Web, you can set `VITE_SIGO_OFFICIAL_SERVICE=<official service origin>` so the sign-in screen shows the official server indicator and a **Switch back to official** action. When unset, the same static bundle still connects to any service via `?service=`.

### Linking a computer to an account

On a computer with a browser, run `sigo login` and confirm the optional Computer link. You can also link later with `sigo computer link`. On headless servers, link the Computer using a Device code:

```sh
SIGO_SERVICE_ORIGIN=https://<Worker> sigo computer link --device-code
```

The terminal prints a device code and verification URL (`https://<Web site>/device?service=…&user_code=…`). Open it on your phone or browser while signed into the same account, confirm the code matches, and approve sign-in. Host daemon registers the `EnvironmentLink` using the environment identity key and then signs out of that temporary account session, storing only which service and account the environment is linked to. Each account can link up to 3 computers by default (configurable via the Worker variable `SIGO_ENVIRONMENT_QUOTA`); phones and browsers do not count toward the quota, and both the CLI and confirmation page explain when the quota is full. Afterwards, run `sigo daemon run` (see [Starting Host daemon](#starting-host-daemon) and [Running as a daemon](#running-as-a-daemon))—it automatically connects to the Relay advertised by the linked service's `/.well-known/sigo`.

For unattended setup (CI, provisioning scripts), skip the device code with a Personal access token created in Settings → **Personal access tokens** ([ADR-0050](./docs/adr/0050-personal-access-tokens-for-cli-and-automation.md)):

```sh
# Read the token from stdin so it stays out of shell history:
printf '%s\n' "$TOKEN_FROM_SECRET_STORE" | SIGO_SERVICE_ORIGIN=https://<Worker> sigo computer link --token
# Or pass it as --token <token>, or set SIGO_TOKEN (an explicit --token wins).
```

For a one-time link, the CLI checks the token's format and checksum locally before contacting the service, uses it once to register the `EnvironmentLink`, never writes it to disk, and does not sign it out. It warns when the token expires within 7 days, and asks you to create a new token when the service rejects it (expired, revoked, or issued by another service).

### Opening from a browser

1. Open `https://<Web site>/?service=https://<Worker>` and sign in with GitHub or Google to reach **My computers** (`/`). Opening a computer navigates to `/computers/<environment-id>`; Settings opens as a dialog over the workbench (`?settings=<section>` for appearance, account, and devices). Each computer shows online status, Host daemon-to-relay latency, or last-seen time when offline.
2. Click **Open** on an online computer. The first time a browser opens a computer, the relay issues a one-time `BootstrapGrant` bound to that browser's device public key (valid for 60 seconds and only for that computer and key). The browser and Host daemon perform an end-to-end encrypted handshake over the relay, present the grant and proof of key possession inside the encrypted channel, and the environment redeems it to trust the browser and create an access session. Subsequent visits connect directly using the browser's device key without requesting another grant.
3. After a relay restart, Host daemon reconnects automatically; use **Reconnect viewer** on the page to resume viewing. **Sign out of this computer** ends only this browser's access session on that computer, and **Reconnect** restores it using the device key.
4. Any trusted browser can revoke other devices from **Devices**. Revocation immediately closes that browser's sessions and prevents the account from issuing new grants for it; the revoked page shows that it can no longer open the computer.

### New-device notices and device list

When a new device connects via your account for the first time, Host daemon logs a new-device notice locally, and already-trusted browsers show a banner at the top of the workbench (`<Device> just connected to this computer through your account`) with **That was me** and **Not me, revoke** actions. **Devices** lists every device allowed to access the computer: name, type, how it was added, date added, and last active time. Device names are self-reported (e.g., browsers report `Chrome · macOS` from the User-Agent) for identification only and are never used for trust decisions.

On the environment itself, the CLI provides the same operations (identify a device by a prefix of at least 8 characters from the list):

```sh
sigo devices                    # List devices (unconfirmed devices are marked pending confirmation)
sigo devices confirm <device>   # Confirm ("That was me")
sigo devices revoke <device>    # Revoke: closes sessions immediately and removes push registrations
sigo devices restore <device>   # Clear a revocation or denial so the device can connect via account again
```

Revocation deletes all access sessions for that device in a single transaction, closes active terminal streams within a second, and prevents the account from signing new grants for it. Revoked and denied devices appear at the bottom of `sigo devices`; `restore` only removes the revocation record so the device can reconnect via your account next time (still requiring verification-code approval if **New-device approval** is on).

### New-device approval and verification codes

Enable **New-device approval** at the bottom of **Devices**, or run `sigo devices approval on` on the environment. Once enabled, any new device signed into the same account lands on a waiting screen (`Waiting for <Computer> to approve`) displaying an `XXXX-XXXX` verification code. The exact same code appears in Host daemon's local output, `sigo devices`, and the approval banner on trusted browsers. Approve only after confirming the codes match:

```sh
sigo devices approval on|off     # Can only be changed locally or from a trusted device
sigo devices approve <device>    # Approve: creates trusted device and access session atomically; new device opens automatically
sigo devices deny <device>       # Deny: new device sees denied state and account cannot sign new grants for it
```

The verification code is derived from the environment public key, device public key, grant challenge, and device nonce (the device commits to its nonce before fetching the challenge, so swapping either key or nonce after seeing the challenge is rejected). Codes remain valid for 10 minutes; on expiration, the waiting screen automatically requests a fresh code. A cloud-issued grant cannot obtain an access session or toggle the approval policy before approval.

In default mode, an environment trusts its linked service: if the service is compromised, an attacker could issue grants or swap the environment public key as a man-in-the-middle ([ADR-0002](./docs/adr/0002-accounts-and-relay-replace-invites.md#consequences)). Enabling **New-device approval** forces both attacks through the verification-code check. The relay can see environment IDs, online status, traffic size, and timing, but cannot see terminal contents or obtain access sessions. Browsers keep separate device keys per service and computer.

### Accounts and deletion

Run `sigo unlink` on a linked computer and confirm the device code with its linked account to remove that computer from **My computers** and free a quota slot. This disconnects its Relay connections. Local terminals and device trust records remain on the computer.

You can delete your account from the bottom of **My computers** (requires a sign-in within the last 24 hours; otherwise sign out and back in first). The service unlinks all computers under the account, deletes sessions and sign-in identities, and stops signing grants for any device. Running `sigo status` on a computer (or restarting Host daemon) reports that the account was unlinked; already-trusted devices on the environment remain intact until you decide whether to revoke them.

`https://<Worker>/.well-known/sigo` returns the service version, enabled sign-in providers, JWKS URL, and allowed Web origin; Host daemon verifies grants against that JWKS. Web stores the account session token in `localStorage` for its own origin, removing it and revoking the server session on sign-out.

## Desktop local workbench

On a macOS or Linux desktop running `herdr-core`, build and launch Electron:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @sigo/desktop start
```

The first Electron launch downloads its runtime. On startup, Desktop discovers cores from the system runtime directory and `herdr-core`'s local state directory, so it works even when the cloud service is offline. When multiple cores are running locally, click **Change** next to the local core status to pick one; if core is unreachable, click **Choose another socket**. The selection is persisted in the state directory and shared by the workbench, desktop-hosted Host daemon, and CLI Host daemon across restarts. If the saved core is unavailable, Desktop reports that it cannot reach the local core instead of silently switching to another core. Setting `HC_SOCKET` to an absolute path overrides the saved selection and hides the picker. Use **Refresh terminals** or **Reconnect now** to discover newly started cores.

Desktop and Web share the same core layout. Select a terminal to create a tab or split right/down, and navigate the workbench with Tab and Enter. Typing in a terminal implicitly takes control and resizes the PTY to the current window. On Desktop, press Enter on the terminal output region to enter input mode, and Shift+Escape to return to output. On Web, first click **Calibrate exit key**, test the shortcut in the dialog to confirm that the OS, browser, and assistive technologies do not intercept it, and save; before calibration, terminal output and pane menus remain accessible. Calibration is saved per browser origin and OS and survives refreshes and sign-outs; if a combination conflicts, test another in the dialog. Desktop windows, local browsers, and phones are all Host daemon clients, so Host daemon arbitrates control uniformly. Direct `hc` CLI connections to core can still send input and resize the PTY.

Closing a pane, closing a window, or quitting Sigo only disconnects the corresponding viewer—core keeps the program running so you can reopen it from the terminal list later. To stop a program inside core, run `hc kill <terminal-address>`.

Desktop hosts Host daemon in the background as an Electron utility process. It discovers the same local cores, uses `SIGO_STATE_DIR` (default `~/.sigo`), and binds an OS-assigned loopback port. When `SIGO_SERVICE_ORIGIN` is configured, the workbench shows sign-in buttons such as **Continue with GitHub**: signing in via the system browser returns to Desktop over the `sh.sigo.desktop:` deep link, Desktop links the computer to the account with the environment key, Host daemon connects to the relay, and the computer appears online in Web **My computers**. The desktop window accesses the local core through this Host daemon as well (the main process forwards requests over loopback as the local owner), so it continues working without signing in or when offline; if Host daemon exits unexpectedly, the view briefly disconnects and reconnects automatically after Desktop restarts it. Closing all windows keeps Sigo and Host daemon running: all platforms show a tray icon (menu bar on macOS) whose first row displays Host daemon status along with open/quit actions, and macOS also restores windows from the Dock. Quitting Sigo stops the hosted Host daemon too; when online, quitting from the tray, app menu, Dock, or Cmd+Q prompts for confirmation (OS shutdown/logout skips the prompt). You cannot start a second `sigo daemon run` against the same state directory—the later process reports the holder and exits. Conversely, if `sigo daemon run` is already running when you launch Desktop, Desktop connects directly to that Host daemon, displays that Host daemon is managed by the CLI in the tray and settings, and leaves it running when Desktop quits; if the CLI Host daemon stops later, Desktop takes over hosting and the page reconnects automatically.

The desktop main process holds no environment state. It owns only native shell responsibilities—window chrome, title bar, menu shortcuts, tray, launch-at-login, deep links, OS notifications, Host daemon lifecycle, and the desktop account session—while terminals, Inbox, device management, and core selection all come from Host daemon so desktop windows and local browsers see the exact same state ([ADR-0014](./docs/adr/0014-one-environment-service-per-computer.md)).

### Releasing Desktop

Use the [`release-desktop` skill](.agents/skills/release-desktop/SKILL.md) to release the next patch or supply an explicit version.

The **Desktop release** workflow runs when a new `desktop-vX.Y.Z` tag is pushed. Select a commit on `main` whose `ci-ok` job passed. The tagged commit declares its installer targets in [the Desktop target list](.github/desktop-targets.json). CI runs Desktop E2E, builds and verifies every declared installer, then publishes them with `SHA256SUMS` in an immutable GitHub Release. The current list includes separate signed and notarized DMGs for Apple Silicon (arm64) and Intel (x64), an unsigned Windows x64 NSIS installer, and Linux x64 and ARM64 AppImages. Users install [herdr-core](https://herdr.dev/core/) separately. On Windows, Desktop discovers the local Core's named pipe and uses a state directory inside the current user's profile.

```sh
git fetch origin
git tag -a desktop-v0.1.0 <verified-main-sha> -m "Sigo Desktop 0.1.0"
git push origin desktop-v0.1.0
```

Check a downloaded installer's digest against `SHA256SUMS` from the same release. To verify Linux build provenance with the GitHub CLI, run `gh attestation verify <AppImage> --repo sigoai/sigo`. Rerun a failed workflow against the same tag. After publication, ship fixes under a new version.

To test one installer without releasing, open **Desktop release** in **Actions**, choose **Run workflow**, and select a branch and target. The installer is available as a workflow artifact. macOS preview DMGs are ad-hoc signed.

Keep immutable releases enabled in GitHub settings. Restrict creation of `desktop-v*` tags to releasers and block updates and deletion. Restrict the macOS `desktop-signing` environment to those tags and configure these secrets.

| Secret                 | Description                                                           |
| ---------------------- | --------------------------------------------------------------------- |
| `MAC_CSC_LINK`         | Base64-encoded Developer ID Application `.p12` containing private key |
| `MAC_CSC_KEY_PASSWORD` | Password for the `.p12` certificate                                   |
| `APPLE_API_KEY_BASE64` | Base64-encoded App Store Connect team API private key (`.p8`)         |
| `APPLE_API_KEY_ID`     | App Store Connect Key ID                                              |
| `APPLE_API_ISSUER`     | App Store Connect Issuer ID                                           |

The Windows installer filename ends in `.unsigned.exe`. Windows may display an unverified publisher warning. See [ADR-0043](./docs/adr/0043-desktop-release-publication.md) for the release rules.

In the tag-restricted `desktop-release` environment, configure `DESKTOP_RELEASE_APP_ID` and the `DESKTOP_RELEASE_APP_PRIVATE_KEY` secret for a GitHub App installed on this repository with read-only Administration permission. CI uses its short-lived token to check that immutable releases are enabled. The workflow token handles Release creation and uploads.

The main CI gate uses the prebuilt terminal engine pinned by [`wasm.json`](./packages/terminal-vt/wasm.json). If the pinned GitHub Release asset is missing, publish it with the [Terminal VT wasm workflow](./.github/workflows/terminal-vt-wasm.yml) before running main CI. The Desktop release workflow rebuilds this engine from source and checks it against the pin before packaging.

### Building a local macOS preview

Install Rust with the `wasm32-unknown-unknown` target. The terminal VT downloads a prebuilt release when Zig is unavailable. See [Local terminal engine](#local-terminal-engine-wasm-libghostty-vt) for the source build. The local DMG is ad-hoc signed by default. Its bundle ID is `sh.sigo.desktop`, matching the sign-in callback scheme.

```sh
pnpm install --frozen-lockfile
pnpm exec turbo run build --filter=@sigo/desktop...
pnpm --filter @sigo/desktop package:mac 0.1.0
# Use arm64 on Apple Silicon, x64 on Intel.
bash apps/desktop/scripts/verify-dmg.sh .scratch/desktop-package/Sigo-0.1.0-mac-arm64.dmg
```

See [macOS DMG packaging research](./docs/research/desktop-packaging.md) for upstream workflow details and trade-offs.

In environments with a graphical session, you can run desktop E2E acceptance tests against a real core; tests start and stop an isolated core automatically.

### Local terminal engine (wasm libghostty-vt)

`packages/terminal-vt` compiles the pinned Ghostty commit, the search patch, and Sigo's wasm bindings (`zig/sigo_vt.zig`: row-packed cell export, event buffers, history, and search) into a `wasm32-freestanding` `ReleaseSmall` `dist/ghostty-vt.wasm` that runs inside the parser worker pool ([ADR-0028](./docs/adr/0028-local-terminal-presentation.md)). Binaries are not committed to git; `wasm.json` records the build-input digest and artifact SHA-256:

- Local builds download the release artifact per `wasm.json`, verify its SHA-256, and cache it under the gitignored `packages/terminal-vt/prebuilds/` directory. Set `SIGO_TERMINAL_VT_PREBUILT=1` to require the prebuilt artifact or `SIGO_TERMINAL_VT_PREBUILD_BASE=<url-or-dir>` to override where it comes from.
- CI and `node packages/terminal-vt/scripts/build.ts --source` build from the version and patches in [ghostty.json](./packages/terminal-vt/ghostty.json), download and verify the pinned Zig compiler, and check the resulting hash against `wasm.json`. After changing the source inputs, run `node packages/terminal-vt/scripts/build.ts --update` to update `wasm.json` and publish the artifact with the Terminal VT wasm workflow.

Unit tests load the exact same wasm in Node. When `SIGO_TEST_HC` is set, the `core-parity` test feeds identical bytes into an isolated core and compares directly against `hc read --lines`; when unset, it compares against recorded fixtures in `test/fixtures` (update with `SIGO_VT_FIXTURE_UPDATE=1`).

```sh
SIGO_TEST_DESKTOP=1 SIGO_TEST_HC="$(command -v hc)" pnpm test
```

`desktop-host-daemon.spec.ts` only requires `SIGO_TEST_DESKTOP=1`: a local Worker stands in for the account service and a fixture stubs GitHub OAuth to verify that signing in brings the computer online in Web **My computers**, closing windows keeps it online, and quitting marks it offline.

## Viewing and typing on mobile

iOS builds require Xcode and CocoaPods. Android builds require JDK 17, Android SDK 36, NDK, and CMake, targeting `arm64-v8a` and `x86_64`. Development builds use the Expo CLI to generate native projects. They prefer the checksum-verified Ghostty libraries pinned in `packages/terminal-vt/ghostty.json`. When the inputs have no matching prebuilt release, they compile locally with a downloaded and verified Zig toolchain. No system Zig installation is required. See [mobile Ghostty build and release instructions](./docs/agents/mobile-terminal-snapshots.md#native-builds).

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @sigo/mobile ios --device
pnpm --filter @sigo/mobile android --device
```

Set `EXPO_PUBLIC_SIGO_SERVICE_ORIGIN` at build time to configure the service origin. Sign in to the same account in the app and open a computer from **My computers**: the first visit obtains a one-time grant for the device key from the relay, and later visits connect directly with the device key. Cold launches restore the last opened terminal.

Terminals open immediately in observing view; opening, focusing, scrolling, rotating, and toggling the soft keyboard do not resize the PTY on the computer. When dimensions differ, the viewport scales or pads locally, and you can pan horizontally or vertically. Selecting **Scroll terminal history** scrolls Ghostty's scrollback vertically. Long-press to select text, or use **Read screen text** to open selectable text for VoiceOver or TalkBack.

The reply composer stays pinned at the bottom. Edit your draft with the system IME—pressing Return confirms candidates or inserts a newline, and tapping **Send reply** sends the draft plus a trailing carriage return. The first send implicitly takes control and resizes the PTY to the mobile viewport first. On iPad, the terminal view also accepts hardware keyboard input directly, taking control on the first keystroke. After rotation or keyboard show/hide, the device holding control remeasures and sends the updated size. Control arbitration applies within the same Host daemon; direct `hc` CLI connections to core remain usable.

After unlocking or reconnecting, the app restores the latest screen for the same terminal while preserving any unsent draft. If another device typed recently, the top bar shows `<Device> just typed` while keeping your draft intact—sending again switches the PTY back to your viewport. If a disconnect happens mid-submit, check the terminal screen to see whether the input arrived before deciding whether to resend.

For physical-device verification, open the same probe terminal in an isolated core from iOS, Android, and a browser. Verify multi-screen CJK wide characters, scrolling, text selection, and copy. Alternate typing across devices to confirm keys sent before the control ack arrive in order, PTY size follows the last typing device, and the header reports who just typed. Test Chinese IME composition and newlines to confirm no extra bytes reach the probe before tapping **Send reply**, then verify the delivered bytes. While holding control, rotate the phone and confirm the soft keyboard and send button remain usable and PTY size tracks the visible area. Lock the phone, type from another device to update the screen, then unlock and verify the probe PID, updated screen, remote-input notice, and input history.

## Mobile Inbox and encrypted push notifications

From a computer's terminal view, open **Inbox**. The list reads live requests reported as `blocked` by core in that environment. Tapping an entry or OS notification re-verifies the request against the environment: stale requests clearly indicate whether they were already answered, superseded, or came from an ended terminal. Valid requests open the terminal view, where sending a reply implicitly takes control. If core does not provide a request identity, the list shows a notice with a link to the terminal. Because core does not yet expose a structured reply API that verifies request identity and prevents duplicate execution, all replies go through terminal input.

Background notifications require configuring APNs and FCM for Sigo's app identifier in your Expo project, and setting `expo.android.googleServicesFile` for Android builds. Put the project ID in Expo's `extra.eas.projectId` or pass `EXPO_PUBLIC_EAS_PROJECT_ID` at build time. Host daemons linked to an account deliver alerts through the service's push gateway (which stores only push tokens and delivery records; set the Worker secret `EXPO_ACCESS_TOKEN` if your Expo project enables push security). When a service has no gateway, Host daemon is unlinked, or `SIGO_EXPO_ACCESS_TOKEN` / `SIGO_EXPO_PUSH_ORIGIN` is explicitly set, Host daemon connects directly to Expo. After installing a native build, enable encrypted notifications on the mobile Inbox screen and grant notification permissions. Registrations belong to a specific computer; tapping an alert reconnects to that computer over the relay to verify the request. See [Expo Push Notifications Setup](https://docs.expo.dev/push-notifications/push-notifications-setup/).

Host daemon reads the event-driven agent projection and sends three alert tiers: `Needs you` uses `time-sensitive`, `Error` uses `active`, and `Done` uses `passive`. `Needs you` deduplicates by request identity; `Error` and `Done` deduplicate by `(device, terminal, turn, state)`. Alerts are suppressed if a trusted device is currently viewing that terminal in the foreground. Alerts for the same terminal share a thread, and the badge count equals unread `Needs you` items on that computer. Expo receives only a placeholder message, routing tokens, a random registration ID, and AES-256-GCM ciphertext (capped at 3 KB, trimming trailing terminal lines first if needed). On iOS, the Notification Service Extension (added by `apps/mobile/plugins/with-notification-service.js`) decrypts the payload before display into the title, prompt text, and trailing terminal lines, leaving lock-screen preview visibility to iOS **Show Previews**; on Android, only data messages are sent and the app decrypts before displaying. If decryption fails, it falls back to an unable-to-decrypt notice. Expo tickets indicate acceptance by Expo, while delivery receipts indicate acceptance by APNs or FCM. Opening an alert records read state, while core status transitions determine whether the request is resolved. When a send outcome is unknown, the deduplication record is retained and the live request remains accessible in Inbox. Revoking a device deletes its push registrations and delivery records.

`Needs you` notifications include quick actions: `1`, `2`, `⏎`, **Reply…**, **Mark read**, and **Remind in 1 hour**. Key and reply actions require device unlock (`authenticationRequired` on iOS; `setAuthenticationRequired(true)` on Android 12+ via `patches/expo-notifications@58.1.9.patch`; Android below 12 opens the app to confirm on Quick Reply). Executing an action runs the same background `inbox/reply` verification as Quick Reply; if the request is stale or its outcome is unknown, the app posts a local notification that opens Quick Reply with details. **Mark read** and **Remind in 1 hour** do not require unlock and queue locally if offline until the app returns to the foreground. Once a request is handled elsewhere (or superseded, or the terminal ends), Host daemon sends a sealed "handled elsewhere" replacement using the same collapse key (`collapseId` on iOS, notification tag on Android), skipping devices that already replied to or opened it; opening the app also clears notifications for requests no longer present in Inbox.

## Development

For everyday development, run the browser workflow:

```sh
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev` connects by default to your daily core (`herdr-core`'s `default` session with real terminals; it fails rather than starting it if not running), starts Host daemon and the Vite dev server in this worktree, prints the instance name, URL, and connected core, and opens your browser as the local owner. It runs workspace source directly without needing `pnpm build`: edits in `apps/web` hot-reload without dropping terminal streams, while edits in Host daemon, contexts, or packages automatically restart Host daemon and reconnect the page to the same terminal. The page title and status bar show the instance name (the worktree directory name). Because layout and space edits write into the connected core, pass `--dev-core` when experimenting or running agent dev instances so your daily core stays untouched.

| Command                    | Purpose                                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `pnpm dev`                 | Connect to your daily core (real data); never starts or stops it                                            |
| `pnpm dev --dev-core`      | Connect to the shared dev core (`~/.sigo-dev`, starting it if needed); leaves it running on exit            |
| `pnpm dev --isolated`      | Start a throwaway isolated core for this instance (same isolation as acceptance tests); stops and cleans up |
| `pnpm dev --core <socket>` | Connect to a specific core (e.g., another session or core version); leaves it running on exit               |
| `pnpm dev --no-open`       | Do not open a browser automatically                                                                         |
| `pnpm dev:desktop`         | Same as above plus a hot-reloading desktop window connected to the same Host daemon (does not open browser) |
| `pnpm dev:open`            | Open the current worktree's dev instance (`--print` prints the tokenized URL only)                          |
| `pnpm dev:api <path>`      | POST to the dev instance's `/api/*` as local owner (e.g., `/api/layout`)                                    |
| `pnpm dev:core status`     | Check whether the shared dev core is running and list active dev instances                                  |
| `pnpm dev:core stop`       | Stop the shared dev core                                                                                    |

Multiple worktrees can run `pnpm dev` in parallel: Vite picks the next free port starting at 5173, and each worktree keeps its own state directory under `.scratch/dev/state` so Access, Inbox marks, and local credentials never collide, while instances sharing a core see the same terminals and Spaces. `Ctrl+C` cleans up only the current instance. Test newer core versions with `--isolated` or `--core`. Use `pnpm dev:desktop` when editing native shell features (title bar, menu shortcuts, tray) or previewing Web changes inside the desktop window: the desktop window loads Vite from this instance and sends `/api` to this instance's Host daemon, sharing control arbitration with any open browser tab (restart after main-process edits; see the `verify-desktop` skill). When instance A types and takes control, instance B sees only the resize and cannot identify the other instance—matching the product boundary for direct `hc` CLI input.

## Verification

```sh
pnpm exec playwright install chromium
pnpm check        # Fast local gate: excludes Playwright
pnpm check:full   # Full local reproduction: fast gate + full Playwright, cached by git tree
SIGO_TEST_HC="$(command -v hc)" pnpm test
python3 docs/prototypes/dual-viewer/replay.py
```

`pnpm check` is the everyday fast gate: it runs formatting, lint, type checking, Rust checks, and `pnpm test:unit` (verifying generated token outputs, building packages, checking D1 migration drift, and running the Vitest projects listed in `vitest.config.ts`). It excludes Playwright; during development, run the targeted `playwright test <spec>` for the area you changed. Run `pnpm check:full` locally when reproducing a full gate pass (serialized across worktrees with a shared lock and cached by git tree). Formatting is enforced by `oxfmt` (including import sorting and Tailwind/NativeWind class sorting)—run `pnpm format` to fix formatting issues. The initial full-repo formatting commit is listed in `.git-blame-ignore-revs`; configure `git config blame.ignoreRevsFile .git-blame-ignore-revs` locally to skip it in `git blame`. Linting uses type-aware `oxlint` where any warning fails the build (see `.oxlintrc.json` for rules and rationales; disable comments must include `-- <reason>`).

`ci-ok` requires all planned CI jobs and matrix members to succeed. The compatibility tier remains the default for PRs and pushes to `main`. It runs static, TypeScript, Rust, Mobile bundle, unit, integration, browser, and Linux Gallery checks. Documentation-only changes run formatting and docs checks. The `verification-shadow` artifact records the dependency plan and how it compares with the observed jobs.

The full matrix adds fixture Web, Desktop, renderer GPU, and real-Core Web checks. Request it with the `ci:full` PR label or a manual CI dispatch. Nightly also runs the full matrix, bypasses Turbo task-result reads, and builds the workspace from a fresh checkout with task caching disabled. A failed nightly opens or updates a `ci-nightly` issue.

After representative full-matrix shadow runs cover the known regressions without change-related failures outside the plan, maintainers can set the repository variable `SIGO_CI_PLAN` to `incremental`. The dependency plan then selects jobs on ordinary PRs and pushes to `main`, including real-Core, GPU, or Desktop checks when relevant. The full-matrix entry points stay available.

`pnpm check:full` and `pnpm test` default to local Unix-socket protocol fixtures. Setting `SIGO_TEST_HC` runs browser acceptance tests against a real isolated core. Per-frame sampling and latency budgets form the perf lane (`@perf`, `tooling/tests/perf-lane.ts`): CI runs the functional variant of those specs and skips the `@perf` variant, so run the perf lane locally or on dedicated hardware before landing rendering, switching, or input-latency changes (see [Acceptance Conventions](./docs/agents/acceptance.md#perf-lane)). Observing tests run two cores containing `t7` simultaneously and verify probe PID, PTY size, and keystrokes. Dual-browser takeover tests verify the exact bytes and dimensions received by the probe and test the direct `hc attach` boundary. Replaying the dual-viewer prototype and real CLI acceptance tests requires Python 3. Encrypted push acceptance tests run against a real isolated core and a local Expo stub covering receipts, repeat opens, restarts, and stale-request feedback.

- [Glossary](./GLOSSARY.md) and [Domain Model](./docs/domain-model.md)
- [Independent Repository and Web Pairing (ADR-0001)](./docs/adr/0001-independent-repository-and-web-pairing.md) and [Terminal Experience (ADR-0004)](./docs/adr/0004-terminal-experience.md)
- [Contributing Guide](./CONTRIBUTING.md) and [Security Policy](./SECURITY.md)
