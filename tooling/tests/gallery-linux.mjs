#!/usr/bin/env node
// Generate / verify Gallery Linux screenshot baselines using the official Playwright image (SIGO-144).
// Image tag comes from the installed @playwright/test version and must match CI's container.image;
// pinned to linux/amd64 to avoid Chromium rasterization differences between Apple Silicon and CI.
//
//   pnpm gallery:linux                         # Verify *-web-linux.png
//   pnpm gallery:linux --update-snapshots      # Regenerate baselines and write them back to the repo
//   pnpm gallery:linux --repeat-each=3         # Pass extra arguments through to Playwright
//
// Do not mount host node_modules into the container: copy the worktree (excluding .git / node_modules / build outputs)
// into the container's own /work and install dependencies there so macOS native deps do not leak into the Linux process;
// copy only the generated Linux baselines back to the repo.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);
const playwrightVersion = JSON.parse(
  readFileSync(require.resolve("@playwright/test/package.json"), "utf8"),
).version;
const pnpmVersion = JSON.parse(
  readFileSync(join(repo, "package.json"), "utf8"),
).packageManager.replace(/^pnpm@/, "");
const image = `mcr.microsoft.com/playwright:v${playwrightVersion}-noble`;
const snapshotDir = "tooling/tests/gallery.spec.ts-snapshots";

function fail(message) {
  console.error(message);
  process.exit(1);
}

try {
  execFileSync("docker", ["info"], { stdio: "ignore" });
} catch {
  fail("Docker is unavailable: start Docker Desktop / daemon, then rerun pnpm gallery:linux.");
}

const extraArgs = process.argv.slice(2);
const inner = `
set -euo pipefail
mkdir -p /work
# GNU tar exits 1 if concurrent host activity updates a directory mtime (e.g. test-results); treat exit 1 as a warning.
(tar -C /src --warning=no-file-changed --exclude=node_modules --exclude='*/node_modules' --exclude=.git \
  --exclude=.turbo --exclude='*/.turbo' --exclude=test-results --exclude=.worktrees \
  --exclude=.scratch --exclude='./apps/mobile/android' --exclude='./apps/mobile/ios' \
  --exclude='./apps/mobile/build' --exclude='./target' --exclude='./apps/desktop/target' \
  --exclude='./apps/desktop/.nsh' --exclude='./docs/design/export/*/*' -cf - . || [ "$?" -eq 1 ]) \
  | tar -C /work -xf -
cd /work
NODE_VER="$(cat .nvmrc)"
TOOL_STAMP="/opt/sigo-gallery-tools/.versions"
WANT="node=\${NODE_VER} pnpm=${pnpmVersion}"
if [ ! -f "$TOOL_STAMP" ] || [ "$(cat "$TOOL_STAMP")" != "$WANT" ]; then
  npm install --prefix /opt/sigo-gallery-tools --no-fund --no-audit \
    "node@\${NODE_VER}" "pnpm@${pnpmVersion}"
  printf '%s' "$WANT" > "$TOOL_STAMP"
fi
export PATH="/opt/sigo-gallery-tools/node_modules/.bin:$PATH"
pnpm install --frozen-lockfile --ignore-scripts
set +e
pnpm exec playwright test --config tooling/tests/playwright-gallery.config.ts --project=web \
  tooling/tests/gallery.spec.ts ${extraArgs.map((arg) => JSON.stringify(arg)).join(" ")}
status=$?
set -e
extras=( ${snapshotDir}/*-web-linux.png )
if [ -e "\${extras[0]}" ]; then
  cp "\${extras[@]}" "/src/${snapshotDir}/"
fi
exit "$status"
`;

console.log(`[gallery:linux] image=${image} platform=linux/amd64`);
const result = spawnSync(
  "docker",
  [
    "run",
    "--rm",
    "--platform",
    "linux/amd64",
    "-v",
    `${repo}:/src`,
    "-v",
    "sigo-gallery-tools:/opt/sigo-gallery-tools",
    "-v",
    "sigo-gallery-npm:/root/.npm",
    "-v",
    "sigo-gallery-pnpm-store:/root/.local/share/pnpm/store",
    "-e",
    "SIGO_GALLERY_SCREENSHOTS=linux",
    "-e",
    "CI=",
    "-w",
    "/work",
    image,
    "bash",
    "-lc",
    inner,
  ],
  { stdio: "inherit" },
);
if (result.error) fail(`docker run failed: ${result.error.message}`);
process.exit(result.status ?? 1);
