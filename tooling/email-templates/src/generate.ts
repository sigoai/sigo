import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { BASE_EMAIL_TARGET, renderGeneratedModule } from "./render.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

async function main(): Promise<void> {
  const targetPath = join(repoRoot, BASE_EMAIL_TARGET);
  const expected = await renderGeneratedModule();

  if (process.argv.includes("--check")) {
    let actual = "";
    try {
      actual = readFileSync(targetPath, "utf8");
    } catch {
      // Missing generated file is treated as out of sync.
    }
    if (actual !== expected) {
      console.error(
        `Generated email templates are out of sync with tooling/email-templates; run pnpm email:generate:\n${BASE_EMAIL_TARGET}`,
      );
      process.exit(1);
    }
    console.log(`Email templates are in sync (${BASE_EMAIL_TARGET}).`);
    return;
  }

  mkdirSync(dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, expected);
  console.log(`Generated ${BASE_EMAIL_TARGET}`);
}

await main();
