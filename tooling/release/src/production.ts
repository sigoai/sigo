// Production baseline observation, release verification, and promotion checks.
import { fingerprint, type Authorization, type BaselineSnapshot } from "./authorization.ts";
import {
  readBaseline,
  sameDeployments,
  versionsOf,
  writeBaseline,
  type Baseline,
  type VerifiedVersions,
} from "./baseline.ts";
import { accountId, readDeployments, waitForDeployments, type Deployments } from "./cloudflare.ts";
import { observeShas, requireDeployments } from "./deployments.ts";
import { summary } from "./output.ts";
import { describeShas, ORIGINS, TARGETS, type ReleaseEnvironment } from "./plan.ts";
import { confirmEmpty, probesMatch, verifyPublic, waitForSha } from "./probes.ts";
import { smoke } from "./smoke.ts";

export async function productionSnapshot(
  token?: string,
): Promise<{ snapshot: BaselineSnapshot; deployments: Deployments | null }> {
  const [baseline, deployments] = await Promise.all([
    readBaseline(token),
    readDeployments("production", token),
  ]);
  const identity = fingerprint({ account: accountId(), record: baseline.revision, deployments });
  let snapshot: BaselineSnapshot;
  if (!deployments) {
    if (baseline.status !== "missing") {
      throw new Error("Production Workers are absent but a baseline record exists");
    }
    await confirmEmpty("production");
    snapshot = { status: "empty", shas: null, token: identity };
  } else if (
    baseline.status === "verified" &&
    sameDeployments(baseline.record.deployments, deployments) &&
    (await probesMatch("production", baseline.record.shas))
  ) {
    snapshot = { status: "verified", shas: baseline.record.shas, token: identity };
  } else {
    const shas = await observeShas("production", versionsOf(deployments), token);
    await smoke(ORIGINS.production);
    snapshot = { status: "reconcile", shas, token: identity };
  }

  const [recordAfter, deploymentsAfter] = await Promise.all([
    readBaseline(token),
    readDeployments("production", token),
  ]);
  if (
    baseline.revision !== recordAfter.revision ||
    !sameDeployments(deployments, deploymentsAfter)
  ) {
    throw new Error("Production changed while its baseline was being observed");
  }
  return { snapshot, deployments };
}

export async function verifyRelease(
  env: ReleaseEnvironment,
  { shas, versions }: VerifiedVersions,
  token?: string,
): Promise<Baseline> {
  const deployments = await waitForDeployments(env, versions, token);
  const origins = ORIGINS[env];
  await Promise.all(TARGETS.map((target) => waitForSha(target.probe(origins), shas[target.unit])));
  await smoke(origins);
  const observed = await requireDeployments(env, token);
  const changes = TARGETS.flatMap(({ name }) => {
    const expected = deployments[name];
    const actual = observed[name];
    return expected.id === actual.id && expected.version === actual.version
      ? []
      : [
          `${name}: expected deployment ${expected.id} (version ${expected.version}), observed ${actual.id} (version ${actual.version})`,
        ];
  });
  if (changes.length > 0) {
    throw new Error(
      `Active Worker deployments changed during ${env} verification: ${changes.join("; ")}`,
    );
  }
  summary(`- ${env} smoke passed`);
  return { schema: 3, shas, deployments };
}

export async function verifyPromotion(
  env: ReleaseEnvironment,
  authorization: Authorization,
  stagedToken?: string,
) {
  const token = process.env["CLOUDFLARE_RELEASE_READ_TOKEN"];
  if (!token)
    throw new Error("A read-only Cloudflare release token is required to recheck production");
  if (env === "production") {
    const initial = await requireDeployments("staging", token);
    const { candidate, units } = authorization.plan;
    await verifyPublic("staging", Object.fromEntries(units.map((unit) => [unit, candidate])));
    if (
      stagedToken !== fingerprint({ authorization, deployments: initial }) ||
      !sameDeployments(initial, await requireDeployments("staging", token))
    ) {
      throw new Error("The verified staging deployment changed. Run a fresh release.");
    }
  }
  const { snapshot, deployments } = await productionSnapshot(token);
  if (fingerprint(snapshot) !== fingerprint(authorization.plan.baseline)) {
    throw new Error("The production baseline changed. Run a fresh release plan.");
  }
  summary(
    `- Production baseline confirmed: ${snapshot.status} at ${snapshot.shas ? describeShas(snapshot.shas) : "empty"}`,
  );
  return { snapshot, deployments };
}

export async function recordProduction(env: ReleaseEnvironment, verified: Baseline) {
  if (env !== "production") return;
  await writeBaseline(verified);
  summary(`- Recorded production baseline ${describeShas(verified.shas)}`);
}
