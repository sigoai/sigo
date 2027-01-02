// What both environments serve, and who deploys to them.
import { z } from "zod";

import { lockHolder } from "./lock.ts";
import { ORIGINS, TARGETS, type ReleaseEnvironment, type Target } from "./plan.ts";
import { requestPublic } from "./smoke.ts";

const versionSchema = z.object({ sha: z.string(), release: z.string().optional() });

async function describe(env: ReleaseEnvironment, target: Target) {
  try {
    const response = await requestPublic(target.probe(ORIGINS[env]));
    const { sha, release } = versionSchema.parse(await response.json());
    return release ? `${sha} (release ${release})` : sha;
  } catch {
    // An origin that does not answer is a status to report, not a failure of this command.
    return "unavailable";
  }
}

/** Reads the public versions, and with the read-only release token also the locks. */
export async function reportStatus() {
  const token = process.env["CLOUDFLARE_RELEASE_READ_TOKEN"];
  for (const env of ["staging", "production"] as const) {
    const versions = await Promise.all(TARGETS.map((target) => describe(env, target)));
    console.log(env);
    for (const [index, { name }] of TARGETS.entries())
      console.log(`  ${name.padEnd(8)}${versions[index]}`);
    const holder = token ? ((await lockHolder(env, token)) ?? "nobody") : "unknown (no token)";
    console.log(`  ${"busy".padEnd(8)}${holder}`);
  }
}
