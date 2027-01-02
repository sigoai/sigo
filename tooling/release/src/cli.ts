// Official Service release (ADR-0040), run by `.github/workflows/release.yml` or `pnpm release:local` (ADR-0138).
//
// Forward releases require a verified artifact that the same run built.
//
// A release moves the Service (Relay and API), Web, or both, as its plan says; the rest stays as it is.
//
// deploy: records each Worker's active version, applies additive D1 migrations, deploys Relay -> API -> Web with
// `wrangler deploy --env <env>`, waits for each version probe, and verifies the public contract. Failure during
// deployment or verification restores the Workers' prior versions in reverse order. D1
// migrations are forward-only and are never rolled back, so every migration must stay compatible with the previous
// release (split destructive changes across two releases).
//
// Manual rollback restores a recorded set of verified Worker versions in reverse deploy order.
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { z } from "zod";

import { digestSchema, packArtifact, withVerifiedArtifact } from "./artifact.ts";
import { authorize, readAuthorization } from "./authorization.ts";
import { inspectWorkspaceCoverage } from "./cloudflare.ts";
import { deploy } from "./deploy.ts";
import { withReleaseLock } from "./lock.ts";
import { currentOrigin, runIdSchema } from "./origin.ts";
import { setOutput } from "./output.ts";
import { shaSchema, releaseEnvironmentSchema } from "./plan.ts";
import { productionSnapshot } from "./production.ts";
import { rollback } from "./rollback.ts";
import { reportStatus } from "./status.ts";

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      env: { type: "string" },
      sha: { type: "string" },
      release: { type: "string" },
      workspace: { type: "string" },
      archive: { type: "string" },
      digest: { type: "string" },
      "artifact-id": { type: "string" },
      "build-attempt": { type: "string" },
      authorization: { type: "string" },
      staged: { type: "string" },
    },
  });
  const command = positionals[0];
  const path = z.string().min(1);
  switch (command) {
    case "authorize": {
      // Inputs come from the release workflow's plan and build jobs.
      const plan: unknown = JSON.parse(process.env["RELEASE_PLAN"] ?? "null");
      const authorization = authorize(plan, {
        id: runIdSchema.parse(values["artifact-id"]),
        digest: digestSchema.parse(values.digest),
        attempt: runIdSchema.parse(values["build-attempt"]),
      });
      setOutput("authorization", JSON.stringify(authorization));
      return;
    }
    case "pack-artifact": {
      const artifact = await packArtifact(
        resolve(path.parse(values.workspace)),
        resolve(path.parse(values.archive)),
        shaSchema.parse(values.sha),
        process.env["WEB_ONLY"] === "true",
      );
      console.log(JSON.stringify(artifact));
      return;
    }
    case "verify-artifact":
    case "deploy": {
      const archive = resolve(path.parse(values.archive));
      const digest = digestSchema.parse(values.digest);
      const sha = shaSchema.parse(values.sha);
      const attempt = runIdSchema.parse(values["build-attempt"]);
      if (command === "verify-artifact") {
        await withVerifiedArtifact(archive, digest, sha, attempt, () =>
          console.log(`Verified ${digest} for ${sha}`),
        );
        return;
      }
      const env = releaseEnvironmentSchema.parse(values.env);
      const id = runIdSchema.parse(values["artifact-id"]);
      const release = runIdSchema.parse(values.release);
      await withVerifiedArtifact(archive, digest, sha, attempt, (directory, webOnly) => {
        const authorization = readAuthorization(values.authorization, sha, release, {
          id,
          digest,
          attempt,
        });
        if (webOnly && authorization.plan.units.includes("service"))
          throw new Error("A Web-only archive cannot deploy the Service");
        return withReleaseLock(env, release, (lock) =>
          deploy(env, sha, release, directory, authorization, lock, values.staged),
        );
      });
      return;
    }
    case "rollback": {
      const env = releaseEnvironmentSchema.parse(values.env);
      await withReleaseLock(env, currentOrigin().run, () => rollback(env));
      return;
    }
    case "status":
      await reportStatus();
      return;
    case "inspect-coverage":
      await inspectWorkspaceCoverage();
      return;
    case "baseline":
      if (values.env !== "production") throw new Error("The baseline query is for production");
      console.log(JSON.stringify((await productionSnapshot()).snapshot));
      return;
    default:
      throw new Error(
        "usage: cli.ts <authorize|pack-artifact|verify-artifact|deploy|rollback|status|baseline|inspect-coverage>",
      );
  }
}

await main();
