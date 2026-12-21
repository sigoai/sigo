# Desktop Release Operations

## Auto-update feed (`updates.sigo.sh`)

Desktop in-app updates are served anonymously over HTTPS from Cloudflare R2 bucket `sigo-desktop-updates` bound to custom domain `https://updates.sigo.sh` (`minTLS: 1.2`). This feed is isolated from `sigo.sh`, `api.sigo.sh`, and `relay.sigo.sh` and requires no Account Service or Worker runtime. The NSH feed lives under the `nsh/` prefix.

### Infrastructure provisioning (`cf` CLI)

If recreating or auditing the bucket in the Sigo Cloudflare account:

```sh
cf r2 buckets create --name sigo-desktop-updates
cf r2 buckets domains custom create sigo-desktop-updates \
  --domain updates.sigo.sh \
  --zone-id <sigo.sh-zone-id> \
  --enabled \
  --min-tls 1.2
cf r2 buckets domains custom get updates.sigo.sh --bucket-name sigo-desktop-updates
```

### Credentials

The protected `desktop-signing` environment holds `MAC_CSC_LINK` (Developer ID Application certificate and private key as a base64 PKCS#12 file), `MAC_CSC_KEY_PASSWORD`, `APPLE_API_KEY_BASE64`, `APPLE_API_KEY_ID`, and `APPLE_API_ISSUER`. Configure `SIGO_RUNTIME_PUBLIC_KEY` at repository scope for the bundled Host daemon.

Create an R2 API token scoped to **Object Read & Write** on the single bucket **`sigo-desktop-updates`** (never grant account-wide or bucket-admin permissions) and store these in the GitHub `desktop-release` environment:

- `CLOUDFLARE_ACCOUNT_ID`: Cloudflare account ID owning `sigo-desktop-updates`.
- `R2_UPDATES_ACCESS_KEY_ID` and `R2_UPDATES_SECRET_ACCESS_KEY`: bucket-scoped R2 S3 credentials.
- `SIGO_DESKTOP_UPDATE_SIGNING_KEY` (secret): Ed25519 PKCS#8 key that signs `latest.json`.
- `SIGO_DESKTOP_UPDATE_PUBLIC_KEY` (variable): public key pin. Set the same value in both `desktop-signing` and `desktop-release`. The package embeds the pin from `desktop-signing`.

Optional: `R2_UPDATES_BUCKET` (defaults to `sigo-desktop-updates`) and `R2_UPDATES_ENDPOINT` (`apps/desktop/scripts/r2-nsh-transport.ts`).

### Signed two-phase publication

`apps/desktop/scripts/publish-nsh-update.ts` has three commands:

- `stage` signs `latest.json` and writes `latest.json.sig` for a packaged archive (needs `SIGO_DESKTOP_UPDATE_SIGNING_KEY`).
- `publish` verifies the signature, schema, archive SHA-256, and size before any upload. Phase 1 uploads immutable `nsh/releases/v<version>/{Sigo-<version>-macos-aarch64.tar.gz,latest.json,latest.json.sig}` (`Cache-Control: public, max-age=31536000, immutable`). The publisher checks new objects with `HEAD` and compares existing content before reuse. Phase 2 then overwrites `nsh/stable/latest.json` and `.sig` (`public, max-age=60, must-revalidate`). `--pause` performs Phase 1 only, and `--dry-run` uploads nothing.
- `set-minimum-version` signs and publishes `nsh/stable/minimum-version.json` (`--minimum-version`, `--download-url`, `--ttl-days`, default 90), which makes older clients require an update.

```sh
SIGO_DESKTOP_UPDATE_SIGNING_KEY=... node apps/desktop/scripts/publish-nsh-update.ts stage \
  --version <X.Y.Z> --archive <Sigo-X.Y.Z-macos-aarch64.tar.gz> --out <stage-dir> --base-url https://updates.sigo.sh
node apps/desktop/scripts/publish-nsh-update.ts publish --version <X.Y.Z> --archive <archive> \
  --manifest <stage-dir>/latest.json --signature <stage-dir>/latest.json.sig --public-key <pin> --dry-run
curl -fsSi https://updates.sigo.sh/nsh/stable/latest.json
```

Confirm HTTP `200`, `cache-control: public, max-age=60, must-revalidate`, and the expected `version`.

### Holding or rolling back a release

Never rewrite objects under `nsh/releases/v<version>/`; they are immutable. There is no dedicated pause or rollback command. To hold a release, publish it with `--pause` so the stable feed does not advance. To point the stable feed back at an earlier version, rerun `publish` with that version's archive, `latest.json`, and `latest.json.sig` (downloadable from `https://updates.sigo.sh/nsh/releases/v<version>/`). Run maintenance when the stable publication job is idle. Record which command ran and verify the live feed afterwards. Rolling the feed back stops offering the newer update and leaves already-upgraded installs at their current version.

### Post-release cross-version acceptance

After shipping a release `vN+1` while `vN` is installed on a real Apple Silicon Mac:

1. Confirm `https://updates.sigo.sh/nsh/stable/latest.json` reports `v<N+1>` and its signature verifies (the `publish-nsh` job does this with `verifyNshManifestBytes`).
2. Install `Sigo-<N>-macos-aarch64.dmg`, launch Sigo, sign in (Host daemon online, mobile phone connected), and start an active terminal in `herdr-core`.
3. Trigger `Sigo -> Check for Updates...` (or wait for the background check), wait until the update is staged, and restart to update.
4. Confirm Sigo relaunches at `v<N+1>`, the window route and tab are restored from the update handoff, the `herdr-core` terminal stayed alive with uninterrupted output, and the mobile client reconnects through Host daemon or Relay.
