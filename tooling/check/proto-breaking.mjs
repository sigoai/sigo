// Runs `buf breaking` against the target branch (defaulting to `origin/main`,
// falling back to `main`). When the target branch does not yet contain `proto/`
// (initial introduction PR), exits cleanly with an informational message.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function git(...args) {
  return execFileSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function hasRef(ref) {
  try {
    git("rev-parse", "--verify", "--quiet", ref);
    return true;
  } catch {
    return false;
  }
}

function resolveTargetRef() {
  const explicit = process.env.SIGO_PROTO_BREAKING_REF?.trim();
  if (explicit) {
    if (!hasRef(explicit)) {
      throw new Error(`SIGO_PROTO_BREAKING_REF=${explicit} does not exist in git.`);
    }
    return explicit;
  }
  if (hasRef("origin/main")) return "origin/main";
  if (hasRef("main")) return "main";
  throw new Error(
    "Cannot run buf breaking: neither origin/main nor main exists. Fetch main first or set SIGO_PROTO_BREAKING_REF.",
  );
}

function resolveBufScript() {
  const requireFromRoot = createRequire(path.join(repoRoot, "package.json"));
  const pkgPath = requireFromRoot.resolve("@bufbuild/buf/package.json");
  return path.join(path.dirname(pkgPath), "bin", "buf");
}

const targetRef = resolveTargetRef();
const trackedProto = git("ls-tree", "-r", "--name-only", targetRef, "--", "proto");
if (!trackedProto) {
  console.log(`Skipping buf breaking: ${targetRef} does not contain proto/ yet.`);
  process.exit(0);
}

execFileSync(
  process.execPath,
  [resolveBufScript(), "breaking", "--against", `.git#ref=${targetRef}`],
  {
    cwd: repoRoot,
    stdio: "inherit",
  },
);
