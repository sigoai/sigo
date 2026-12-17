// Runs `buf breaking` against the target branch (defaulting to `origin/main`,
// falling back to `main`). When the target branch does not yet contain `proto/`
// (initial introduction PR), exits cleanly with an informational message.
//
// Fail-closed by default. Only an explicit, auditable ADR-0081 cutover marker
// (`proto/ADR-0081-BREAKING-CUTOVER.json` or `SIGO_PROTO_BREAKING_ALLOW_ADR=0081`)
// permits the one-shot Phase B breaking consolidation to pass during cutover.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const WAIVER_REL = "proto/ADR-0081-BREAKING-CUTOVER.json";
const ALLOWED_ADR = "0081";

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

function resolveBufBin() {
  const ext = process.platform === "win32" ? ".cmd" : "";
  return path.join(repoRoot, "node_modules", ".bin", `buf${ext}`);
}

function readAdrWaiver() {
  const envAdr = process.env.SIGO_PROTO_BREAKING_ALLOW_ADR?.trim();
  if (envAdr === ALLOWED_ADR) {
    return {
      source: `SIGO_PROTO_BREAKING_ALLOW_ADR=${ALLOWED_ADR}`,
      adr: ALLOWED_ADR,
      ticket: "ADR-0081",
      removeIn: "post-cutover",
    };
  }
  const waiverPath = path.join(repoRoot, WAIVER_REL);
  if (!existsSync(waiverPath)) return null;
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
    ticket: typeof parsed.ticket === "string" ? parsed.ticket : "ADR-0081",
    removeIn: typeof parsed.removeIn === "string" ? parsed.removeIn : "SIGO-1008",
  };
}

const targetRef = resolveTargetRef();
const trackedProto = git("ls-tree", "-r", "--name-only", targetRef, "--", "proto");
if (!trackedProto) {
  console.log(`Skipping buf breaking: ${targetRef} does not contain proto/ yet.`);
  process.exit(0);
}

const waiver = readAdrWaiver();
const result = spawnSync(resolveBufBin(), ["breaking", "--against", `.git#ref=${targetRef}`], {
  cwd: repoRoot,
  stdio: "inherit",
});
if (result.error) throw result.error;
if (result.status === 0) {
  if (waiver) {
    console.warn(
      `[proto:breaking] ${waiver.source} is present but no breaking changes remain against ${targetRef}; remove it now.`,
    );
  }
  process.exit(0);
}
if (waiver) {
  console.warn(
    `[proto:breaking] Allowed breaking changes under explicit ADR-${waiver.adr} cutover marker (${waiver.source}, ${waiver.ticket}; remove in ${waiver.removeIn}).`,
  );
  process.exit(0);
}
process.exit(result.status ?? 1);
