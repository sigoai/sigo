# Sigo Bun runtime spike

SIGO-682 supports using Bun 1.4.5 for P1. The prototype builds one executable and passes the existing Sigo CLI suite plus isolated daemon startup on macOS arm64 and Linux arm64. The [Sigo CLI ADR](../adr/0063-sigo-cli.md) records the runtime decision and the fixed-runner release budget.

## Results

- **Storage.** The same Vitest cases exercise both local drivers, including file reopen, binary and null bindings, foreign keys, busy timeout, WAL, migration rollback, and nested savepoints. Node 26 passed its six tests. Bun passed eleven tests, including five cases against `bun:sqlite` and the same five against Bun's `node:sqlite` implementation. The shared Durable Object test passed in both runs. The Bun driver rejects integers outside the JavaScript safe range.
- **Unix socket.** A compiled probe completed an oRPC call over a filesystem Unix socket on both systems, using `Bun.serve` and a client `ws+unix://` URL. The probe uses oRPC 1.17.3. [Bun Unix WebSocket client](https://bun.com/blog/release-notes/bun-v1.3.13)
- **Credential store.** The compiled probe set, read, deleted, and confirmed removal of a uniquely named synthetic entry on macOS through the login user's Keychain and on Linux through libsecret and a fresh GNOME Keyring D-Bus session inside Docker. Linux without a Secret Service is covered by SIGO-710. [Bun secrets](https://bun.com/docs/runtime/secrets)
- **Executable.** Node 26 on macOS passed four Playwright cases. The Bun artifact passed the same four on macOS with `hc 0.1.23` and on Linux with `hc 0.1.22`. The cases verify usage, help, unknown commands, and `start` and `status` against isolated state and a live isolated core. The startup case also requests the Local workbench shell over loopback. Login, Relay, Chat bridge, x64, code signing, and OS-level service supervision were outside these runs.

### Fresh-process startup

Each command ran 30 times as a new process from an empty temporary working directory with isolated HOME, XDG directories, and Sigo state. The numbers include process launch through exit, with normal filesystem caches. The current CLI spells help as `sigo help`. Linux used a copy on the container filesystem. An earlier run starting directly from a macOS bind mount measured 157.5 ms help p50 and 137.5 ms status p50.

| System                                                               | Executable bytes |  Help p50 / p95 | Status p50 / p95 |
| -------------------------------------------------------------------- | ---------------: | --------------: | ---------------: |
| macOS 27.2.1 arm64, Apple M2 Max, Node 26.15.0 timing harness        |      110,080,770 | 82.5 / 153.3 ms |  81.9 / 103.6 ms |
| Debian 12 arm64, Docker LinuxKit 6.5.11, Node 26.14.0 timing harness |      130,206,712 | 84.7 / 153.3 ms |  69.3 / 121.3 ms |

These runs establish local measurements. The release budget still uses the fixed CI runner against the P1 command tree.

## Build findings

1. The CLI uses top-level await, so the bytecode build uses ESM format explicitly. A raw ESM compilation produced an executable but failed at launch because the bundler could not resolve `@parcel/watcher`'s platform-dependent native require. The spike selects and embeds the actual platform `watcher.node` and uses Parcel's own wrapper. [Bun bytecode](https://bun.com/docs/compiler/bytecode) and [standalone native add-ons](https://bun.com/docs/compiler/executables)
2. After fixing the watcher, the raw daemon still attempted to resolve `@sigo/web/assets` from the bundle's virtual filesystem. Bun can embed the files but its virtual filesystem failed the `realpath` checks in the current Web asset server. The prototype embeds a compressed archive and extracts it into a private temporary directory on `start`. The existing server reads those files and the process removes them on normal exit.
3. The prototype wires `@sigo/sqlite-store/bun` into the existing merged Bot database. The other existing daemon stores still run through Bun's `node:sqlite` compatibility API. Node remains the development and test runtime. The spike build lives in acceptance tooling and leaves the existing Node packaging path in use. Use it as evidence for P1 packaging, including a dedicated check for any side process that re-invokes the executable.

## Reproduce

Use Bun 1.4.5, Node 26, and the repository's `hc` release. Run the build and storage cases from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm build:test --filter @sigo/host-daemon...
pnpm exec vitest run --project sqlite-store
bun node_modules/vitest/vitest.mjs run --project sqlite-store --pool threads

mkdir -p .scratch/sigo-bun
bun tooling/accept/build-sigo-bun-spike.mjs .scratch/sigo-bun/sigo
node tooling/accept/measure-sigo-bun-spike.mjs .scratch/sigo-bun/sigo
SIGO_TEST_CLI="$PWD/.scratch/sigo-bun/sigo" SIGO_TEST_HC="$(command -v hc)" \
  pnpm exec playwright test --config tooling/tests/playwright.config.ts --project=web \
  tooling/tests/sigo-cli.spec.ts --workers=1
```

For a Linux arm64 build on macOS, provide `bun-linux-arm64` and the absolute path to the extracted `watcher.node` from `@parcel/watcher-linux-arm64-glibc@2.6.0` as the last two build arguments. Run timing and Playwright on Linux. To reproduce in Docker, mount the checkout read-only, copy the executable to the container filesystem, and pass a writable Playwright `--output` path. Use the Linux `hc` binary and Python 3 inside that container.

The separate probe resolves oRPC through the existing Workspace package's dependency installation.

```sh
mkdir -p contexts/workspaces/.scratch .scratch/sigo-bun
cp tooling/accept/sigo-bun-probe.mjs contexts/workspaces/.scratch/
bun build --compile --bytecode --format=esm contexts/workspaces/.scratch/sigo-bun-probe.mjs \
  --outfile .scratch/sigo-bun/probe
.scratch/sigo-bun/probe socket
.scratch/sigo-bun/probe secrets
```

On Linux, run the Secrets probe with libsecret and an unlocked Secret Service in the session. The checked Linux setup used a disposable Debian container with `dbus`, `gnome-keyring`, and `libsecret-1-0`, and a new session from `dbus-run-session`. The probe uses a random entry name and cleans up its own entry.
