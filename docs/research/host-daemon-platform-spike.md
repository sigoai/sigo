# Host daemon platform spike (SIGO-710)

## Decisions

| Question                                                     | Result                                                                                                                                                       | Decision                                                                                                                                                                                      |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Can the daemon identify a local Unix socket peer?            | A compiled Bun binary matched the expected peer PID and UID on macOS and Linux.                                                                              | **Go** on Bun 1.3.14 with a version-pinned descriptor adapter. Retest through the actual WebSocket upgrade path. Use a native socket adapter if Bun ceases to expose the accepted descriptor. |
| Can new connections reach a worker while generations change? | A separate client process reached both generations at one stable path during promotion on macOS and Linux. An existing connection drained on the old worker. | **Go** with per-generation sockets and an atomic symlink rename. Keep the old generation alive until the replacement accepts connections.                                                     |
| Can `Bun.secrets` store login credentials on headless Linux? | Every operation failed without libsecret, and again with libsecret installed but no session bus. A private file could be written, read, and deleted.         | **No-go** as the sole Linux backend. Offer an owner-only file under the state directory when Secret Service is unavailable on a headless host.                                                |
| Which macOS registration path supports a standalone CLI?     | Both fixture plists validated. Apple's `SMAppService` LaunchAgent contract requires an app bundle. Registration and Settings behavior remain unverified.     | **Go** with a direct per-user LaunchAgent plist as the v1 design. **No-go** on `SMAppService` as the sole installer unless Sigo also distributes an app bundle for standalone installs.       |

## Reproduction and observations

The Bun-era probes were removed from the tree after the Rust daemon replaced the Bun Host daemon. They are preserved at [tooling/spikes/host-daemon-platform@8523b653e](https://github.com/sigoai/sigo/tree/8523b653e6a79ead481c5d7d6edeba18275b67e9/tooling/spikes/host-daemon-platform); to rerun them, check out that commit (for example `git worktree add /tmp/sigo-spike 8523b653e6a79ead481c5d7d6edeba18275b67e9`) and run the commands below from its root. Runs used macOS 27.2.1 (26B131) on arm64 and Debian 13.4 on arm64 with the Docker Desktop LinuxKit 6.5.11 kernel. The Linux container used an unprivileged UID 1000 and a read-only source mount. Its runtime image was `oven/bun:1.3.14` (manifest digest `sha256:e10577f0db68676a7024391c6e5cb4b879ebd17188ab750cf10024a6d700e5c4`). No Sigo services or core were required.

### Unix socket peer and worker handoff

On macOS, run from the repository root with Bun 1.3.14.

```sh
probe=tooling/spikes/host-daemon-platform
bin_dir=$(mktemp -d /tmp/sigo-platform-bin.XXXXXX)
bun build --compile "$probe/peer.mjs" --outfile "$bin_dir/peer" && "$bin_dir/peer"
bun build --compile "$probe/handoff.mjs" --outfile "$bin_dir/handoff" && "$bin_dir/handoff"
```

On Linux, run the same two probes in a disposable container. This also exercises the baseline headless credential case.

```sh
probe="$PWD/tooling/spikes/host-daemon-platform"
docker run --rm --network none --user 1000:1000 \
  --mount "type=bind,src=$probe,dst=/probe,readonly" oven/bun:1.3.14 sh -ec '
  for probe in peer handoff headless-secrets; do
    bun build --compile "/probe/$probe.mjs" --outfile "/tmp/$probe"
    env -u DBUS_SESSION_BUS_ADDRESS -u DISPLAY -u WAYLAND_DISPLAY timeout 15s "/tmp/$probe"
  done
'
```

The peer probe uses the accepted `node:net` socket's internal `_handle.fd` and calls libc through `bun:ffi`. On macOS, `getsockopt(SOL_LOCAL, LOCAL_PEERPID)` returned the child PID and `getpeereid()` returned UID 501. On Linux, `getsockopt(SOL_SOCKET, SO_PEERCRED)` returned the child PID and UID 1000 in one `ucred`. Bun 1.2.8 on macOS exposed no descriptor at `_handle.fd`. Keep the version-sensitive lookup confined to local transport, obtain credentials while the accepted descriptor is live, and define the approval path for unknown peers before enabling Agent context. This probe did not inspect process ancestry or assess adversarial callers under the same UID. [Bun Node compatibility](https://bun.com/docs/runtime/nodejs-compat)

For handoff, the replacement binds its own mode-0600 socket inside the same private directory. The supervisor creates a temporary symlink to the ready socket and renames it over the stable endpoint. The old worker owns only its generation socket, so retiring it cannot remove the stable endpoint or the replacement's generation. Per platform, 20 fresh connections succeeded before promotion, 200 succeeded from a separate process issuing new connections across promotion, and 20 succeeded after the old worker exited. During promotion, macOS routed 6 to the old generation and 194 to the new one. Linux routed 4 to the old generation and 196 to the new one. A connection opened before promotion received another reply from the old worker before it drained. Every request checked the echoed sequence number and the expected generation. The promotion probe covers the filesystem and listener mechanism. Production still needs a readiness check over the actual protocol, rollback before and after promotion, bounded stream resume and deduplication, concurrent install/upgrade, and socket path length checks.

### Headless Linux credentials

The stripped image returned `libsecret not available` for set, get, and delete. With libsecret 0.21.7 installed, a container without a machine ID returned a machine ID error. With a machine ID and no session bus or display, all three operations returned `Cannot autolaunch D-Bus without X11 $DISPLAY`. Observed first failures were within 8 ms and all runs stayed within a 15-second process timeout. The fallback created a file with mode 0600 inside a mode-0700 directory and verified the owner, content, and deletion in each run. [Bun Secrets](https://bun.com/docs/runtime/secrets)

```sh
probe="$PWD/tooling/spikes/host-daemon-platform"
docker run --rm --mount "type=bind,src=$probe,dst=/probe,readonly" \
  oven/bun:1.3.14 sh -ec '
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends libsecret-1-0
  bun build --compile /probe/headless-secrets.mjs --outfile /tmp/headless-secrets
  setpriv --reuid=1000 --regid=1000 --clear-groups env -u DBUS_SESSION_BUS_ADDRESS \
    -u DISPLAY -u WAYLAND_DISPLAY HOME=/tmp timeout 15s /tmp/headless-secrets
  printf "%032x\n" 710 >/etc/machine-id
  setpriv --reuid=1000 --regid=1000 --clear-groups env -u DBUS_SESSION_BUS_ADDRESS \
    -u DISPLAY -u WAYLAND_DISPLAY HOME=/tmp timeout 15s /tmp/headless-secrets
'
```

Before using the file backend, confirm the state directory and file belong to the account and reject symlinks, files of other types, and overly permissive modes. Create a fresh mode-0600 file exclusively in the private directory and rename it atomically. Surface the fallback to the user. Select it when the platform backend is unavailable, while an empty keychain item, a denied request, or a locked keyring should retain its original meaning. Logout deletes the selected stored credential. `SIGO_TOKEN` stays in memory. File permissions protect against other unprivileged users. The plaintext remains readable to the same UID and privileged users, and may be included in backups. Those risks exceed what an available system keychain provides.

### macOS background items

```sh
bash tooling/spikes/host-daemon-platform/macos-registration.sh
```

The offline run built a standalone Mach-O and an app bundle, verified both ad hoc signatures, linted the app metadata and both agent plists, and queried `SMAppService` status. Both invocations returned `.notFound` (raw value 3) for the unregistered fixture. The production helper still needs distribution signing and notarization under SIGO-711. Apple documents placing `SMAppService` LaunchAgent plists in the app bundle and using `BundleProgram` relative to it. A standalone LaunchAgent plist can name the executable in the user runtime store directly. [Apple Service Management](https://developer.apple.com/documentation/servicemanagement/smappservice) [Apple background task management](https://support.apple.com/en-mn/guide/deployment/depdca572563/1/web/1.0)

In a disposable macOS login, run the script with `register` and repeat with `SIGO_SPIKE_SIGN_IDENTITY` set to the distribution signing identity. The script uses a unique label per run, starts a marker-writing helper for each registration method, and unloads its own registrations at exit. Observe whether each variant raises the system background items notification, its displayed name in System Settings > General > Login Items & Extensions, the effective approval status, and whether the marker appears. Check launch after login separately. The offline run cannot establish these outcomes, or whether macOS accepts the ad hoc fixture for live registration. Linux uses `systemd --user`, so the macOS comparison is inapplicable there.
