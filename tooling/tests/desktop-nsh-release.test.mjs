import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";

import { afterEach, beforeEach, describe, test } from "vitest";

import {
  DEFAULT_CACHE_BIN,
  NSH_VERSION,
  automationNshConfig,
} from "../../apps/desktop/scripts/nsh-cli.mjs";
import {
  FEED_CACHE_CONTROL,
  IMMUTABLE_CACHE_CONTROL,
  NSH_STABLE_MANIFEST_KEY,
  NSH_STABLE_MIN_VERSION_KEY,
  NSH_STABLE_SIGNATURE_KEY,
  deriveEd25519PublicKeyBase64Url,
  publishMinimumVersion,
  publishNshRelease,
  stageNshUpdateArtifacts,
  verifyMinimumVersionEnvelope,
  verifyNshManifestBytes,
} from "../../apps/desktop/scripts/publish-nsh-update.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const NSH_WORKFLOW_PATH = join(REPO_ROOT, ".github/workflows/desktop-nsh-package.yml");
const ELECTRON_WORKFLOW_PATH = join(REPO_ROOT, ".github/workflows/desktop-package.yml");
const PACKAGE_SCRIPT_PATH = join(REPO_ROOT, "apps/desktop/scripts/package-nsh-mac.sh");
const DESKTOP_E2E_WORKFLOW_PATH = join(REPO_ROOT, ".github/workflows/desktop-e2e.yml");
const SETUP_NSH_ACTION_PATH = join(REPO_ROOT, ".github/actions/setup-nsh/action.yml");
const NSH_MANIFEST_PATH = join(REPO_ROOT, "apps/desktop/nsh.json");
const NSH_CLI_PATH = join(REPO_ROOT, "apps/desktop/scripts/nsh-cli.mjs");
const WORKSPACE_MANIFEST_PATH = join(REPO_ROOT, "Cargo.toml");

function generatePkcs8Base64Keypair() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const pkcs8Base64 = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  const publicKeyBase64Url = deriveEd25519PublicKeyBase64Url(pkcs8Base64);
  return { pkcs8Base64, publicKeyBase64Url };
}

class MemoryR2Transport {
  objects = new Map();
  operations = [];

  async putObject(input) {
    this.operations.push({ op: "put", key: input.key });
    this.objects.set(input.key, {
      body: new Uint8Array(input.body),
      cacheControl: input.cacheControl,
      contentType: input.contentType,
    });
  }

  async headObject(key) {
    this.operations.push({ op: "head", key });
    const stored = this.objects.get(key);
    if (!stored) return undefined;
    return {
      contentLength: stored.body.byteLength,
      cacheControl: stored.cacheControl,
      contentType: stored.contentType,
    };
  }

  async getObject(key) {
    this.operations.push({ op: "get", key });
    const stored = this.objects.get(key);
    if (!stored) return undefined;
    return {
      body: new Uint8Array(stored.body),
      contentLength: stored.body.byteLength,
      cacheControl: stored.cacheControl,
      contentType: stored.contentType,
    };
  }
}

describe("NSH Desktop update feed publisher and R2 workflow (SIGO-1051)", () => {
  let root;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sigo-nsh-release-test-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("stages signed latest.json + latest.json.sig, publishes two-phase to R2, supports pause without advancing feed, and publishes signed minimum-version.json", async () => {
    const { pkcs8Base64, publicKeyBase64Url } = generatePkcs8Base64Keypair();
    const { publicKeyBase64Url: wrongPublicKey } = generatePkcs8Base64Keypair();
    const transport = new MemoryR2Transport();

    // Release v0.1.0: stage and publish advancing feed.
    const archiveV1 = join(root, "Sigo-0.1.0-macos-aarch64.tar.gz");
    writeFileSync(archiveV1, Buffer.from("tar-gz-complete-app-v0.1.0", "utf8"));
    const stageV1 = stageNshUpdateArtifacts({
      version: "0.1.0",
      archivePath: archiveV1,
      outputDir: join(root, "stage-0.1.0"),
      signingKeyPkcs8Base64: pkcs8Base64,
      notes: "Initial native release",
      baseUrl: "https://updates.sigo.sh",
    });

    // Verified manifest contains only macos-aarch64 and zero `.nshpkg` OTA package field.
    const verifiedV1 = verifyNshManifestBytes(
      stageV1.manifestBytes,
      stageV1.signatureBase64,
      publicKeyBase64Url,
    );
    assert.equal(verifiedV1.version, "0.1.0");
    assert.equal(Object.keys(verifiedV1.platforms).join(","), "macos-aarch64");
    assert.equal("package" in verifiedV1, false);

    // Wrong key or tampered bytes fail closed.
    assert.throws(() =>
      verifyNshManifestBytes(stageV1.manifestBytes, stageV1.signatureBase64, wrongPublicKey),
    );
    const tampered = Buffer.concat([Buffer.from(stageV1.manifestBytes), Buffer.from(" ")]);
    assert.throws(() =>
      verifyNshManifestBytes(tampered, stageV1.signatureBase64, publicKeyBase64Url),
    );

    const pubV1 = await publishNshRelease({
      transport,
      version: "0.1.0",
      archivePath: archiveV1,
      manifestPath: stageV1.manifestPath,
      signaturePath: stageV1.signaturePath,
      publicKeyPin: publicKeyBase64Url,
    });
    assert.equal(pubV1.advancedFeed, true);
    assert.equal(pubV1.uploadedImmutableKeys.length, 3);
    assert.equal(
      transport.objects.get("nsh/releases/v0.1.0/Sigo-0.1.0-macos-aarch64.tar.gz")?.cacheControl,
      IMMUTABLE_CACHE_CONTROL,
    );
    assert.equal(transport.objects.get(NSH_STABLE_MANIFEST_KEY)?.cacheControl, FEED_CACHE_CONTROL);
    assert.equal(transport.objects.get(NSH_STABLE_SIGNATURE_KEY)?.cacheControl, FEED_CACHE_CONTROL);

    // Release v0.2.0 PAUSED (advanceFeed: false): immutable objects uploaded, stable feed stays at 0.1.0!
    const archiveV2 = join(root, "Sigo-0.2.0-macos-aarch64.tar.gz");
    writeFileSync(archiveV2, Buffer.from("tar-gz-complete-app-v0.2.0", "utf8"));
    const stageV2 = stageNshUpdateArtifacts({
      version: "0.2.0",
      archivePath: archiveV2,
      outputDir: join(root, "stage-0.2.0"),
      signingKeyPkcs8Base64: pkcs8Base64,
      baseUrl: "https://updates.sigo.sh",
    });

    const pausedPub = await publishNshRelease({
      transport,
      version: "0.2.0",
      archivePath: archiveV2,
      manifestPath: stageV2.manifestPath,
      signaturePath: stageV2.signaturePath,
      publicKeyPin: publicKeyBase64Url,
      advanceFeed: false,
    });
    assert.equal(pausedPub.advancedFeed, false);
    assert.equal(pausedPub.feedKeys.length, 0);
    assert.ok(transport.objects.has("nsh/releases/v0.2.0/Sigo-0.2.0-macos-aarch64.tar.gz"));

    const liveAfterPause = verifyNshManifestBytes(
      transport.objects.get(NSH_STABLE_MANIFEST_KEY).body,
      new TextDecoder().decode(transport.objects.get(NSH_STABLE_SIGNATURE_KEY).body),
      publicKeyBase64Url,
    );
    assert.equal(liveAfterPause.version, "0.1.0");

    const retryOptions = {
      transport,
      version: "0.2.0",
      archivePath: archiveV2,
      manifestPath: stageV2.manifestPath,
      signaturePath: stageV2.signaturePath,
      publicKeyPin: publicKeyBase64Url,
      requireCurrentOrNewer: true,
    };
    transport.operations.length = 0;
    await publishNshRelease(retryOptions);
    assert.deepEqual(
      transport.operations.filter(({ op }) => op === "put").map(({ key }) => key),
      [NSH_STABLE_SIGNATURE_KEY, NSH_STABLE_MANIFEST_KEY],
    );
    await assert.rejects(
      publishNshRelease({
        ...retryOptions,
        version: "0.1.0",
        archivePath: archiveV1,
        manifestPath: stageV1.manifestPath,
        signaturePath: stageV1.signaturePath,
        advanceFeed: false,
      }),
      /Stable NSH version 0.2.0 is newer/,
    );
    transport.objects.get("nsh/releases/v0.2.0/Sigo-0.2.0-macos-aarch64.tar.gz").body[0] ^= 1;
    await assert.rejects(publishNshRelease(retryOptions), /Existing versioned object differs/);

    // Publish Sigo-owned signed minimum-version.json beside the feed.
    const minResult = await publishMinimumVersion({
      transport,
      policy: {
        schemaVersion: 1,
        channel: "stable",
        minimumVersion: "0.2.0",
        publishedAt: "2026-12-18T00:00:00Z",
        expiresAt: "2027-03-18T00:00:00Z",
        downloadUrl: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
        releaseNotesUrl: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
        reason: "Critical security update",
      },
      signingKeyPkcs8Base64: pkcs8Base64,
    });
    assert.equal(minResult.key, NSH_STABLE_MIN_VERSION_KEY);
    const storedMin = JSON.parse(
      new TextDecoder().decode(transport.objects.get(NSH_STABLE_MIN_VERSION_KEY).body),
    );
    const verifiedMin = verifyMinimumVersionEnvelope(storedMin, publicKeyBase64Url);
    assert.equal(verifiedMin.minimumVersion, "0.2.0");
    assert.throws(() => verifyMinimumVersionEnvelope(storedMin, wrongPublicKey));
  });

  test("desktop-nsh-package.yml targets Apple Silicon macOS arm64 only, orders sign -> notarize -> staple -> archive, and replaces retired Electron workflow", () => {
    const workflow = readFileSync(NSH_WORKFLOW_PATH, "utf8");
    const packageScript = readFileSync(PACKAGE_SCRIPT_PATH, "utf8");

    // Top-level read-only permissions so preview workflow_dispatch never gains write access.
    assert.match(workflow, /^permissions:\n  contents: read$/m);

    // Apple Silicon arm64 ONLY (ADR-0087 section 1): no Intel x64, no Linux AppImage, no Windows exe.
    assert.ok(workflow.includes("aarch64-apple-darwin"));
    assert.ok(workflow.includes("macos-15"));
    assert.equal(workflow.includes("macos-15-intel"), false);
    assert.equal(workflow.includes("x86_64-apple-darwin"), false);
    assert.equal(workflow.includes("AppImage"), false);
    assert.equal(workflow.includes("win-x64"), false);
    assert.equal(workflow.includes(".nshpkg"), false);

    // Post-cutover: Electron release workflow is deleted and NSH release handles desktop-vX.Y.Z tags.
    assert.equal(existsSync(ELECTRON_WORKFLOW_PATH), false);
    assert.ok(workflow.includes("desktop-v[0-9]+.[0-9]+.[0-9]+"));
    assert.ok(!workflow.includes("desktop-nsh-v"));
    assert.match(workflow, /--candidate "\$commit"/);
    assert.match(workflow, /concurrency: desktop-nsh-stable/);
    assert.match(
      workflow,
      /--pause --require-current-or-newer[\s\S]+publish-desktop-release\.sh[\s\S]+name: Advance NSH stable update feed[\s\S]+name: Record completed Desktop publication/,
    );

    assert.match(
      packageScript,
      /SIGO_DESKTOP_RELEASE_VERSION="\$VERSION"[^\n]*\n[^\n]*--app-version "\$VERSION"/,
    );
    assert.ok(packageScript.includes('cp "$APP_DIR/theme.json" "$STAGE_APP/theme.json"'));
    assert.ok(packageScript.includes("pnpm exec turbo run build --filter=@sigo/web..."));

    // Packaging script strictly orders: nsh package --arch arm64 -> daemon copy -> inside-out codesign -> notarytool -> stapler -> tar.gz update archive!
    const nshPkgIdx = packageScript.indexOf("--target macos --arch arm64");
    const daemonInjectIdx = packageScript.indexOf('Contents/Resources/host-daemon"');
    const daemonSignIdx = packageScript.indexOf('sign_item "$DAEMON_DEST"');
    const appSignIdx = packageScript.indexOf('sign_item "$APP_BUNDLE"');
    const notaryIdx = packageScript.indexOf("xcrun notarytool submit");
    const stapleIdx = packageScript.indexOf('xcrun stapler staple "$APP_BUNDLE"');
    const archiveIdx = packageScript.indexOf('tar -czf "$UPDATE_ARCHIVE"');

    assert.ok(nshPkgIdx > -1);
    assert.ok(daemonInjectIdx > nshPkgIdx);
    assert.ok(daemonSignIdx > daemonInjectIdx);
    assert.ok(appSignIdx > daemonSignIdx);
    assert.ok(notaryIdx > appSignIdx);
    assert.ok(stapleIdx > notaryIdx);
    assert.ok(archiveIdx > stapleIdx);
  });

  test("apps/desktop/nsh.json pins NSH exactly and is the single version source for Cargo, the CLI cache, and CI", () => {
    const manifest = JSON.parse(readFileSync(NSH_MANIFEST_PATH, "utf8"));
    assert.match(manifest.nsh, /^=\d+\.\d+\.\d+$/);
    assert.equal(`=${NSH_VERSION}`, manifest.nsh);

    const printed = spawnSync(process.execPath, [NSH_CLI_PATH, "version"], { encoding: "utf8" });
    assert.equal(printed.status, 0, printed.stderr);
    assert.equal(printed.stdout, `${NSH_VERSION}\n`);

    const workspace = readFileSync(WORKSPACE_MANIFEST_PATH, "utf8");
    const nshDeps = [...workspace.matchAll(/^(nsh-[a-z-]+) = (.+)$/gm)];
    assert.ok(nshDeps.length > 0);
    for (const [line, , spec] of nshDeps) {
      const version = spec.startsWith("{")
        ? spec.match(/version = "([^"]+)"/)?.[1]
        : JSON.parse(spec);
      assert.equal(version, `=${NSH_VERSION}`, line);
    }
  });

  test("desktop workflows install the pinned NSH CLI from crates.io through setup-nsh at the path nsh-cli.mjs resolves by default", () => {
    const action = readFileSync(SETUP_NSH_ACTION_PATH, "utf8");
    assert.ok(action.includes("node apps/desktop/scripts/nsh-cli.mjs version"));
    assert.equal(
      /NSH_VERSION: "\d/.test(action),
      false,
      "setup-nsh must not hard-code the NSH version",
    );
    assert.ok(action.includes('cargo install --locked nsh-cli --version "=$NSH_VERSION"'));
    assert.equal(action.includes("--git"), false);
    assert.ok(action.includes('root="$HOME/.cache/sigo-nsh/nsh-v$NSH_VERSION"'));
    assert.ok(
      DEFAULT_CACHE_BIN.endsWith(join(".cache", "sigo-nsh", `nsh-v${NSH_VERSION}`, "bin", "nsh")),
    );
    assert.ok(action.includes('executable="$NSH_ROOT/bin/nsh"'));

    for (const path of [NSH_WORKFLOW_PATH, DESKTOP_E2E_WORKFLOW_PATH]) {
      const workflow = readFileSync(path, "utf8");
      assert.ok(workflow.includes("uses: ./.github/actions/setup-nsh"), path);
      assert.equal(workflow.includes("cargo install --locked --git"), false, path);
    }
  });

  test('nsh.json declares sigo-native as the app\'s own crate under "rust", not as a "dependencies" nshm (ADR-0096)', () => {
    const manifest = JSON.parse(readFileSync(NSH_MANIFEST_PATH, "utf8"));
    assert.equal(manifest.rust, "ext/sigo-native");
    assert.equal(manifest.dependencies?.["sigo-native"], undefined);
  });

  test('the automation build moves sigo-native to a "dependencies" entry, the only nsh.json form that turns on the automation feature', () => {
    const release = {
      name: "Sigo",
      nsh: "=0.10.1",
      rust: "ext/sigo-native",
      window: { title: "Sigo" },
    };
    const staged = automationNshConfig(release, "/repo/apps/desktop");
    assert.deepEqual(staged, {
      name: "Sigo",
      nsh: "=0.10.1",
      window: { title: "Sigo" },
      dependencies: {
        "sigo-native": {
          path: "/repo/apps/desktop/ext/sigo-native",
          features: ["automation"],
        },
      },
    });
    assert.throws(
      () => automationNshConfig({ name: "Sigo" }, "/repo/apps/desktop"),
      /"rust" must name the sigo-native crate/,
    );
  });
});
