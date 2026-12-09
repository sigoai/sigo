// Builds the JS bundle the same way native Release builds do: Xcode / Gradle invoke @expo/cli directly,
// bypassing .bin/expo and its NODE_PATH. Undeclared dependencies in apps/mobile that only resolve via hoisting
// fail here. Metro's transform cache lives under os.tmpdir() and export:embed ignores --reset-cache, so stale
// caches would mask resolution failures; always use a fresh TMPDIR.
// Also verifies dev-only screens stay out of production bundles: the component Gallery is only required inside
// a `__DEV__` branch (index.js), and this check fails if its marker appears in a release bundle.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";

const platforms = ["ios", "android"];
const [platform, ...extra] = process.argv.slice(2);
if (extra.length !== 0 || (platform !== undefined && !platforms.includes(platform))) {
  console.error("Usage: pnpm --filter @sigo/mobile bundle:check [ios|android]");
  process.exit(2);
}

const appRoot = dirname(dirname(new URL(import.meta.url).pathname));
const require = createRequire(join(appRoot, "package.json"));
const cli = require.resolve("@expo/cli", { paths: [require.resolve("expo/package.json")] });
const out = mkdtempSync(join(tmpdir(), "sigo-bundle-"));
const { NODE_PATH: _, ...env } = process.env;
/** Marker present only in dev builds (GALLERY_SCREEN_TEST_ID in `src/dev/gallery/gallery-screen.tsx`). */
const DEV_ONLY_MARKERS = ["sigo-dev-gallery-screen"];

try {
  for (const target of platform === undefined ? platforms : [platform]) {
    execFileSync(
      process.execPath,
      [
        cli,
        "export:embed",
        "--entry-file",
        join(appRoot, "index.js"),
        "--platform",
        target,
        "--dev",
        "false",
        "--bundle-output",
        join(out, `${target}.jsbundle`),
        "--assets-dest",
        join(out, `${target}-assets`),
      ],
      { cwd: appRoot, env: { ...env, CI: "1", TMPDIR: out }, stdio: "inherit" },
    );
    const bundle = readFileSync(join(out, `${target}.jsbundle`), "utf8");
    const leaked = DEV_ONLY_MARKERS.filter((marker) => bundle.includes(marker));
    if (leaked.length > 0) {
      throw new Error(`${target} release bundle contains dev-only code: ${leaked.join(", ")}`);
    }
    console.log(`${target} release bundle: no dev-only markers`);
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}
