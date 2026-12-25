// Fail-closed signed-candidate idle/recovery evidence gate for Desktop release publication.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  assertDesktopIdleReleaseEvidence,
  DESKTOP_IDLE_RELEASE_WAIVER_REASON,
  isDesktopIdleReleaseWaived,
} from "../../../tooling/bench/desktop-nsh/lib/release-evidence.ts";

export const DEFAULT_IDLE_RELEASE_LIMITS_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../tooling/bench/desktop-nsh/release-limits.json",
);

type GateJsonRead =
  | { readonly missing: true }
  | { readonly missing: false; readonly value: unknown };

function readGateJson(path: string, label: string): GateJsonRead {
  try {
    return { missing: false, value: JSON.parse(readFileSync(path, "utf8")) };
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return { missing: true };
    }
    throw new Error(
      `Invalid ${label} at ${path}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

export interface EnforceDesktopIdleReleaseEvidenceInput {
  readonly evidencePath: string;
  readonly limitsPolicyPath: string;
  readonly expectedCommit: string;
  readonly version: string;
  readonly packageDigestSha256: string;
}

export function enforceDesktopIdleReleaseEvidence(
  input: EnforceDesktopIdleReleaseEvidenceInput,
): void {
  if (!input.evidencePath || !input.limitsPolicyPath || !input.expectedCommit) {
    throw new Error(
      "Desktop idle/recovery release gate rejected publication (missing-evidence): publish requires --evidence, --limits, and --commit (candidate full commit).",
    );
  }
  if (isDesktopIdleReleaseWaived(input.version)) {
    console.warn(DESKTOP_IDLE_RELEASE_WAIVER_REASON);
    return;
  }
  const evidenceRead = readGateJson(input.evidencePath, "Desktop idle/recovery release evidence");
  const policyRead = readGateJson(
    input.limitsPolicyPath,
    "Desktop idle/recovery release limits policy",
  );
  if (policyRead.missing) {
    throw new Error(
      `Desktop idle/recovery release gate rejected publication (invalid-policy): Desktop idle/recovery release limits policy is missing: ${input.limitsPolicyPath}.`,
    );
  }
  assertDesktopIdleReleaseEvidence({
    evidence: evidenceRead.missing ? undefined : evidenceRead.value,
    policy: policyRead.value,
    expected: {
      commit: input.expectedCommit.trim().toLowerCase(),
      version: input.version,
      packageDigestSha256: input.packageDigestSha256,
    },
  });
}
