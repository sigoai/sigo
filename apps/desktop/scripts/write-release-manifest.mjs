// Writes release-manifest.json, which binds the digests of a package set to its version and commit,
// and reports the two digests that later jobs check as step outputs.
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const [directory] = process.argv.slice(2);
const { VERSION: version, SOURCE_COMMIT: commit, GITHUB_OUTPUT: output } = process.env;
const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: run } = process.env;
if (!directory || !version || !commit || !output) {
  throw new Error("Usage, in a workflow step: node write-release-manifest.mjs <package-dir>");
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const files = ["dmg", "tar.gz", "tar.gz.sha256"].map((extension) => {
  const name = `Sigo-${version}-macos-aarch64.${extension}`;
  const bytes = readFileSync(join(directory, name));
  return { name, size: bytes.length, sha256: sha256(bytes) };
});
const tag = `desktop-v${version}`;
const workflow = `${server}/${repo}/actions/runs/${run}`;
const manifest = `${JSON.stringify({ version, commit, tag, workflow, files }, null, 2)}\n`;
writeFileSync(join(directory, "release-manifest.json"), manifest);

const archive = files.find(({ name }) => name.endsWith(".tar.gz"));
const outputs = `archive-sha256=${archive.sha256}\nmanifest-sha256=${sha256(manifest)}\n`;
appendFileSync(output, outputs);
process.stdout.write(outputs);
