// Tells who runs `pnpm ship:ios` which computers the build cannot open yet (ADR-0108). It never stops the
// upload: TestFlight does not wait for a Desktop release, and a feed that does not answer changes nothing.
import process from "node:process";
import { fileURLToPath } from "node:url";

import {
  environmentProtocolAt,
  publishedDesktop,
  waitsForDesktop,
} from "./environment-protocol.mjs";

const cwd = fileURLToPath(new URL("../..", import.meta.url));
try {
  const candidate = environmentProtocolAt(cwd, process.argv[2] ?? "HEAD");
  const { version, protocol } = await publishedDesktop(cwd);
  if (waitsForDesktop({ candidate, published: protocol })) {
    console.warn(
      `Note: this build speaks Environment protocol ${candidate}, and the published Desktop ${version} speaks ${protocol}. ` +
        "It cannot open a computer until a Desktop with the same protocol is installed there.",
    );
  }
} catch (error) {
  console.warn(
    `Note: could not compare this build with the published Desktop: ${error instanceof Error ? error.message : String(error)}`,
  );
}
