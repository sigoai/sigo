import { execFileSync } from "node:child_process";
import { randomInt } from "node:crypto";

import { z } from "zod";

import { accountRequest } from "./cloudflare.ts";
import { exerciseOperator } from "./drill-operator.ts";
import { shaSchema } from "./plan.ts";
import { bucket, checkReport, key, profiles, type Profile } from "./workspace-drills.ts";

const scenarios = [
  "write",
  "migration",
  "empty",
  "d1",
  "file",
  "revocation",
  "cursor",
  "offline",
  "undo",
];
export async function runDrill(
  profile: Profile,
  candidate: string,
  execute: (phase: string, request: string) => Promise<unknown>,
  publish: (name: string, value: unknown) => Promise<void>,
) {
  const run = crypto.randomUUID();
  const scope = {
    schema: 1,
    environment: "isolated-staging",
    profile,
    candidate,
    run,
    seed: randomInt(2 ** 32),
  };
  const request = JSON.stringify(scope);
  const latest = key(profile, candidate);
  await publish(latest, { run, ready: false });
  const incidents: Record<string, unknown> = {};
  let cleanup: unknown;
  let measurements: unknown;
  try {
    z.strictObject({
      run: z.literal(run),
      candidate: z.literal(candidate),
      environment: z.literal(scope.environment),
      synthetic: z.literal(true),
      dedicatedResources: z.literal(true),
    }).parse(await execute("provision", request));
    for (const scenario of profile === "small" ? ["write"] : scenarios)
      incidents[scenario] = await exerciseOperator(scenario, scope, execute);
    measurements = await execute("purge", request);
  } finally {
    cleanup = await execute("cleanup", request);
  }
  const report = {
    ...z.record(z.string(), z.unknown()).parse(measurements),
    ...scope,
    incidents,
    cleanupReceipt: cleanup,
    completed: Date.now(),
  };
  const verified = checkReport(report, profile, candidate);
  await publish("archive-" + run, report);
  await publish(latest, { run });
  return verified;
}

if (import.meta.main) {
  try {
    const profile = z.enum(profiles).parse(process.argv[2]);
    const candidate = shaSchema.parse(process.argv[3]);
    const driver = z.string().startsWith("/").parse(process.env["SIGO_DRILL_DRIVER"]);
    const verified = await runDrill(
      profile,
      candidate,
      async (phase, input) => {
        // Keep the report writer token away from the staging adapter.
        const output = execFileSync(driver, [phase], {
          input,
          encoding: "utf8",
          stdio: ["pipe", "pipe", "ignore"],
          env: { PATH: process.env["PATH"], HOME: process.env["HOME"] },
          maxBuffer: 65536,
          timeout: phase === "purge" ? 86400000 : 7200000,
          killSignal: "SIGKILL",
        });
        return JSON.parse(output) as unknown;
      },
      async (name, value) => {
        const response = await accountRequest(bucket + name, "PUT", JSON.stringify(value));
        if (!response.ok) throw new Error("Report write failed");
      },
    );
    console.log(JSON.stringify(verified));
  } catch {
    console.error(
      "Workspace recovery drill failed. Check the private staging driver, cleanup and evidence bucket, then rerun.",
    );
    process.exitCode = 1;
  }
}
