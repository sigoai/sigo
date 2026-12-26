// Stops `pnpm ship:ios` while no published Desktop speaks this tree's Environment protocol (ADR-0108):
// such a build cannot open anybody's computer.
import process from "node:process";
import { fileURLToPath } from "node:url";

import {
  publishedDesktop,
  waitsForDesktop,
  workingEnvironmentProtocol,
} from "./environment-protocol.mjs";

const cwd = fileURLToPath(new URL("../..", import.meta.url));
const candidate = workingEnvironmentProtocol(cwd);
const { version, protocol } = await publishedDesktop(cwd);
if (waitsForDesktop({ candidate, published: protocol })) {
  console.error(
    `This build speaks Environment protocol ${candidate}, but the published Desktop ${version} speaks ${protocol}. ` +
      "Release Desktop first, or build without submitting: pnpm ship:ios --no-submit.",
  );
  process.exitCode = 1;
}
