// Vendored NSH agent skill (`.agents/skills/nsh`), pinned to the NSH version the Desktop app builds
// with. The copy is byte-for-byte upstream `longbridge/nsh` `skills/nsh` at tag `v${NSH_VERSION}`;
// Sigo-specific rules live in `.agents/skills/coding-standards` and win over it. `UPSTREAM.json`
// records the source and a sha256 per file so a local edit or a stale pin fails
// `tooling/tests/nsh-skill.test.mjs`.
//
// Usage: `pnpm skills:sync-nsh` re-vendors the skill for the current `NSH_VERSION`.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { NSH_VERSION } from "../../apps/desktop/scripts/nsh-cli.mjs";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
export const NSH_SKILL_DIR = join(REPO_ROOT, ".agents", "skills", "nsh");
export const UPSTREAM_MANIFEST = "UPSTREAM.json";
export const UPSTREAM_REPOSITORY = "longbridge/nsh";
export const UPSTREAM_PATH = "skills/nsh";

/** The upstream tag the vendored skill must come from. */
export function expectedTag(version = NSH_VERSION) {
  return `v${version}`;
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Hashes every vendored file except the manifest, keyed by POSIX path relative to `dir`. */
export function hashSkillFiles(dir = NSH_SKILL_DIR) {
  const files = {};
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      const name = relative(dir, path).split(sep).join("/");
      if (name === UPSTREAM_MANIFEST) continue;
      files[name] = sha256(readFileSync(path));
    }
  };
  walk(dir);
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));
}

export function readUpstreamManifest(dir = NSH_SKILL_DIR) {
  return JSON.parse(readFileSync(join(dir, UPSTREAM_MANIFEST), "utf8"));
}

/** Returns human-readable problems; empty when the vendored copy matches its pin and manifest. */
export function verifyVendoredSkill(dir = NSH_SKILL_DIR, version = NSH_VERSION) {
  const problems = [];
  const manifest = readUpstreamManifest(dir);
  if (manifest.repository !== UPSTREAM_REPOSITORY || manifest.path !== UPSTREAM_PATH) {
    problems.push(
      `source is ${manifest.repository}/${manifest.path}, expected ${UPSTREAM_REPOSITORY}/${UPSTREAM_PATH}`,
    );
  }
  if (manifest.tag !== expectedTag(version)) {
    problems.push(
      `pinned to ${manifest.tag} but NSH_VERSION is ${version}; run pnpm skills:sync-nsh`,
    );
  }
  const actual = hashSkillFiles(dir);
  for (const [name, hash] of Object.entries(manifest.files)) {
    if (!(name in actual)) problems.push(`${name} is missing`);
    else if (actual[name] !== hash)
      problems.push(`${name} differs from upstream; do not edit vendored files`);
  }
  for (const name of Object.keys(actual)) {
    if (!(name in manifest.files)) problems.push(`${name} is not part of the upstream skill`);
  }
  return problems;
}

async function githubJson(path) {
  const response = await fetch(`https://api.github.com/repos/${UPSTREAM_REPOSITORY}/${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
    },
  });
  if (!response.ok) throw new Error(`GitHub API ${path} failed: ${response.status}`);
  return response.json();
}

/** Downloads `skills/nsh` at the pinned tag into `dir`, replacing its contents. */
export async function syncVendoredSkill(dir = NSH_SKILL_DIR, version = NSH_VERSION) {
  const tag = expectedTag(version);
  const { sha: commit } = await githubJson(`commits/${tag}`);
  const { tree, truncated } = await githubJson(`git/trees/${commit}?recursive=1`);
  if (truncated) throw new Error(`Tree listing for ${tag} is truncated`);
  const blobs = tree.filter(
    (item) => item.type === "blob" && item.path.startsWith(`${UPSTREAM_PATH}/`),
  );
  if (blobs.length === 0) throw new Error(`${UPSTREAM_PATH} does not exist at ${tag}`);

  const downloads = await Promise.all(
    blobs.map(async ({ path }) => {
      const url = `https://raw.githubusercontent.com/${UPSTREAM_REPOSITORY}/${commit}/${path}`;
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Download ${url} failed: ${response.status}`);
      return {
        name: path.slice(UPSTREAM_PATH.length + 1),
        bytes: Buffer.from(await response.arrayBuffer()),
      };
    }),
  );

  rmSync(dir, { recursive: true, force: true });
  for (const { name, bytes } of downloads) {
    const target = join(dir, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
  const manifest = {
    repository: UPSTREAM_REPOSITORY,
    tag,
    commit,
    path: UPSTREAM_PATH,
    files: hashSkillFiles(dir),
  };
  writeFileSync(join(dir, UPSTREAM_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const manifest = await syncVendoredSkill();
  console.log(
    `Vendored ${UPSTREAM_REPOSITORY}/${UPSTREAM_PATH} ${manifest.tag} (${manifest.commit}): ${Object.keys(manifest.files).length} files`,
  );
}
