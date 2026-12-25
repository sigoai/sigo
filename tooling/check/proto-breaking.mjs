// Runs `buf breaking` against the target branch (defaulting to `origin/main`,
// falling back to `main`). When the target branch does not yet contain `proto/`
// (initial introduction PR), exits cleanly with an informational message.
//
// Fail-closed by default. Only an explicit, auditable cutover marker of the one ADR below
// (`proto/ADR-0102-BREAKING-CUTOVER.json` or `SIGO_PROTO_BREAKING_ALLOW_ADR=0102`)
// permits its breaking change to pass. Remove the marker once that change is on main.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ALLOWED_ADR = "0102";
const WAIVER_REL = `proto/ADR-${ALLOWED_ADR}-BREAKING-CUTOVER.json`;

function git(cwd, ...args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function hasRef(cwd, ref) {
  try {
    git(cwd, "rev-parse", "--verify", "--quiet", ref);
    return true;
  } catch {
    return false;
  }
}

function resolveTargetRef(cwd = repoRoot, env = process.env) {
  const explicit = env.SIGO_PROTO_BREAKING_REF?.trim();
  if (explicit) {
    if (!hasRef(cwd, explicit)) {
      throw new Error(`SIGO_PROTO_BREAKING_REF=${explicit} does not exist in git.`);
    }
    return explicit;
  }
  if (hasRef(cwd, "origin/main")) return "origin/main";
  if (hasRef(cwd, "main")) return "main";
  throw new Error(
    "Cannot run buf breaking: neither origin/main nor main exists. Fetch main first or set SIGO_PROTO_BREAKING_REF.",
  );
}

function resolveBufScript() {
  const requireFromRoot = createRequire(path.join(repoRoot, "package.json"));
  const pkgPath = requireFromRoot.resolve("@bufbuild/buf/package.json");
  return path.join(path.dirname(pkgPath), "bin", "buf");
}

export function readAdrWaiver({
  cwd = repoRoot,
  env = process.env,
  waiverPath = path.join(cwd, WAIVER_REL),
} = {}) {
  const envAdr = env.SIGO_PROTO_BREAKING_ALLOW_ADR?.trim();
  if (envAdr === ALLOWED_ADR) {
    return {
      source: `SIGO_PROTO_BREAKING_ALLOW_ADR=${ALLOWED_ADR}`,
      adr: ALLOWED_ADR,
      ticket: `ADR-${ALLOWED_ADR}`,
      removeIn: "post-cutover",
    };
  }
  if (!waiverPath || !existsSync(waiverPath)) return null;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(waiverPath, "utf8"));
  } catch (error) {
    throw new Error(`Invalid ${WAIVER_REL}: ${error.message}`, { cause: error });
  }
  if (
    !parsed ||
    parsed.adr !== ALLOWED_ADR ||
    typeof parsed.reason !== "string" ||
    parsed.reason.trim().length === 0
  ) {
    throw new Error(`${WAIVER_REL} must declare {"adr": "${ALLOWED_ADR}", "reason": "..."}.`);
  }
  return {
    source: WAIVER_REL,
    adr: parsed.adr,
    ticket: typeof parsed.ticket === "string" ? parsed.ticket : `ADR-${ALLOWED_ADR}`,
    removeIn: typeof parsed.removeIn === "string" ? parsed.removeIn : "post-cutover",
  };
}

export function runProtoBreaking({
  cwd = repoRoot,
  env = process.env,
  targetRef = resolveTargetRef(cwd, env),
  waiverPath = path.join(cwd, WAIVER_REL),
  stdio = "inherit",
  runBuf = (ref) =>
    spawnSync(process.execPath, [resolveBufScript(), "breaking", "--against", `.git#ref=${ref}`], {
      cwd,
      stdio,
    }),
  log = (msg) => console.log(msg),
  warn = (msg) => console.warn(msg),
} = {}) {
  const trackedProto = git(cwd, "ls-tree", "-r", "--name-only", targetRef, "--", "proto");
  if (!trackedProto) {
    log(`Skipping buf breaking: ${targetRef} does not contain proto/ yet.`);
    return { exitCode: 0, bufStatus: 0, targetRef, waiver: null };
  }

  const waiver = readAdrWaiver({ cwd, env, waiverPath });
  const result = runBuf(targetRef);
  if (result.error) throw result.error;
  const bufStatus = result.status ?? 1;
  if (bufStatus === 0) {
    if (waiver) {
      warn(
        `[proto:breaking] ${waiver.source} is present but no breaking changes remain against ${targetRef}; remove it now.`,
      );
    }
    return { exitCode: 0, bufStatus, targetRef, waiver };
  }
  if (waiver) {
    warn(
      `[proto:breaking] Allowed breaking changes under explicit ADR-${waiver.adr} cutover marker (${waiver.source}, ${waiver.ticket}; remove in ${waiver.removeIn}).`,
    );
    return { exitCode: 0, bufStatus, targetRef, waiver };
  }
  return { exitCode: bufStatus, bufStatus, targetRef, waiver };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { exitCode } = runProtoBreaking();
  process.exit(exitCode);
}
