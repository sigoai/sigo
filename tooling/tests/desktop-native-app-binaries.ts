// Finds the packaged NSH Desktop apps under test, packaging one that is missing.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const AUTOMATION_APP_BINARY = join(
  REPO_ROOT,
  "apps/desktop/.nsh/out/automation/Sigo.app/Contents/MacOS/Sigo",
);
const RELEASE_APP_BINARY = join(
  REPO_ROOT,
  "apps/desktop/.nsh/out/release/Sigo.app/Contents/MacOS/Sigo",
);

export function ensureAutomationAppBinary(): string {
  const configured = process.env.SIGO_TEST_NATIVE_DESKTOP_APP?.trim();
  if (configured) {
    if (!existsSync(configured)) {
      throw new Error(`SIGO_TEST_NATIVE_DESKTOP_APP does not exist: ${configured}`);
    }
    return configured;
  }
  if (!existsSync(AUTOMATION_APP_BINARY)) {
    execFileSync("pnpm", ["--filter", "@sigo/desktop", "package:automation"], {
      cwd: REPO_ROOT,
      stdio: "inherit",
    });
  }
  if (!existsSync(AUTOMATION_APP_BINARY)) {
    throw new Error(`Expected automation app binary at ${AUTOMATION_APP_BINARY}`);
  }
  return AUTOMATION_APP_BINARY;
}

export function ensureReleaseAppBinary(): string {
  if (!existsSync(RELEASE_APP_BINARY)) {
    execFileSync("pnpm", ["--filter", "@sigo/desktop", "package:mac"], {
      cwd: REPO_ROOT,
      stdio: "inherit",
    });
  }
  if (!existsSync(RELEASE_APP_BINARY)) {
    throw new Error(`Expected release app binary at ${RELEASE_APP_BINARY}`);
  }
  return RELEASE_APP_BINARY;
}
