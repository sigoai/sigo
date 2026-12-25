#!/usr/bin/env node
// CLI for ADR-0093 signed-candidate idle/recovery release evidence (SIGO-1144).
// Commands: verify | signoff. Pure fixtures/temp dirs; never touches live releases.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";

import {
  DESKTOP_IDLE_RELEASE_WAIVER_REASON,
  desktopIdleReleaseLimitsPolicySchema,
  isDesktopIdleReleaseWaived,
  signOffDesktopIdleReleaseLimits,
  verifyDesktopIdleReleaseEvidence,
} from "./lib/release-evidence.ts";

const DEFAULT_POLICY_PATH = resolve(import.meta.dirname, "release-limits.json");

function argValue(args, flags) {
  for (const flag of flags) {
    const index = args.indexOf(flag);
    if (index !== -1 && index + 1 < args.length) return args[index + 1];
  }
  return undefined;
}

function argValues(args, flag) {
  const values = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === flag && index + 1 < args.length) {
      values.push(args[index + 1]);
      index += 1;
    }
  }
  return values;
}

function usage() {
  return [
    "Usage:",
    "  node tooling/bench/desktop-nsh/release-evidence.mjs verify \\",
    "    --evidence <release-evidence.json> [--policy <release-limits.json>] \\",
    "    --commit <40-char SHA> --version <X.Y.Z> \\",
    "    (--archive <Sigo-X.Y.Z-macos-aarch64.tar.gz> | --package-digest <sha256>)",
    "  node tooling/bench/desktop-nsh/release-evidence.mjs signoff \\",
    "    [--policy <pending-release-limits.json>] --out <release-limits.json> \\",
    "    --run <run1/release-evidence.json> --run <run2/...> --run <run3/...> \\",
    "    [--signed-off-at <ISO timestamp>]",
  ].join("\n");
}

function readJsonOrUndefined(path, label) {
  try {
    return { ok: true, value: JSON.parse(readFileSync(path, "utf8")) };
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return { ok: false, missing: true, message: `${label} file is missing: ${path}` };
    }
    return {
      ok: false,
      missing: false,
      message: `${label} is not valid JSON at ${path}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function runVerify(args) {
  const evidencePath = argValue(args, ["--evidence"]);
  const policyPath = argValue(args, ["--policy"]) ?? DEFAULT_POLICY_PATH;
  const commit = argValue(args, ["--commit", "--candidate-commit"]);
  const version = argValue(args, ["--version", "--package-version"]);
  const archivePath = argValue(args, ["--archive", "--package-archive"]);
  const explicitDigest = argValue(args, ["--package-digest"]);

  if (!evidencePath || !commit || !version || (!archivePath && !explicitDigest)) {
    console.error(usage());
    return 2;
  }

  let packageDigestSha256 = explicitDigest?.trim().toLowerCase();
  if (archivePath) {
    let archiveBytes;
    try {
      archiveBytes = readFileSync(resolve(archivePath));
    } catch (error) {
      console.error(
        `Unable to read release archive ${archivePath}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 1;
    }
    const archiveDigest = createHash("sha256").update(archiveBytes).digest("hex");
    if (packageDigestSha256 && packageDigestSha256 !== archiveDigest) {
      console.error(
        `Package digest mismatch: --package-digest ${packageDigestSha256} does not match archive sha256 ${archiveDigest}.`,
      );
      return 1;
    }
    packageDigestSha256 = archiveDigest;
  }

  if (isDesktopIdleReleaseWaived(version.trim())) {
    const result = { valid: true, state: "waived", reasons: [DESKTOP_IDLE_RELEASE_WAIVER_REASON] };
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }

  let evidence;
  const evidenceRead = readJsonOrUndefined(
    resolve(evidencePath),
    "Desktop idle/recovery release evidence",
  );
  if (evidenceRead.ok) {
    evidence = evidenceRead.value;
  } else if (evidenceRead.missing) {
    evidence = undefined;
  } else {
    const result = {
      valid: false,
      state: "invalid-evidence",
      reasons: [`Invalid Desktop idle/recovery evidence: ${evidenceRead.message}.`],
    };
    console.log(JSON.stringify(result, null, 2));
    return 1;
  }

  const policyRead = readJsonOrUndefined(
    resolve(policyPath),
    "Desktop idle/recovery release limits policy",
  );
  if (!policyRead.ok) {
    console.log(
      JSON.stringify(
        {
          valid: false,
          state: "invalid-policy",
          reasons: [`Invalid Desktop idle/recovery release limits policy: ${policyRead.message}.`],
        },
        null,
        2,
      ),
    );
    return 1;
  }
  const result = verifyDesktopIdleReleaseEvidence({
    evidence,
    policy: policyRead.value,
    expected: {
      commit: commit.trim().toLowerCase(),
      version: version.trim(),
      packageDigestSha256: packageDigestSha256 ?? "",
    },
  });
  console.log(JSON.stringify(result, null, 2));
  return result.valid ? 0 : 1;
}

function runSignoff(args) {
  const policyPath = argValue(args, ["--policy"]) ?? DEFAULT_POLICY_PATH;
  const outPath = argValue(args, ["--out"]);
  const signedOffAt = argValue(args, ["--signed-off-at"]);
  const runPaths = argValues(args, "--run");
  if (!outPath || runPaths.length === 0) {
    console.error(usage());
    return 2;
  }
  const policyRead = readJsonOrUndefined(
    resolve(policyPath),
    "Desktop idle/recovery release limits policy",
  );
  if (!policyRead.ok) {
    console.error(policyRead.message);
    return 1;
  }
  const basePolicy = desktopIdleReleaseLimitsPolicySchema.parse(policyRead.value);
  const runs = runPaths.map((path) => {
    const resolved = resolve(path);
    const bytes = readFileSync(resolved);
    let evidence;
    try {
      evidence = JSON.parse(bytes.toString("utf8"));
    } catch (error) {
      throw new Error(
        `Reference run evidence is not valid JSON at ${resolved}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    return { evidence, bytes: new Uint8Array(bytes) };
  });
  const signed = signOffDesktopIdleReleaseLimits({
    policy: basePolicy,
    runs,
    ...(signedOffAt ? { signedOffAt } : {}),
  });
  writeFileSync(resolve(outPath), `${JSON.stringify(signed, null, 2)}\n`);
  console.log(JSON.stringify(signed, null, 2));
  return 0;
}

function main(argv) {
  const [command, ...rest] = argv;
  if (command === "verify") return runVerify(rest);
  if (command === "signoff") return runSignoff(rest);
  console.error(usage());
  return 2;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
