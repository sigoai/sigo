// Worker deployment lookup and release metadata checks.
import type { Versions } from "./baseline.ts";
import { readDeployments, workerSha, type Deployments } from "./cloudflare.ts";
import type { ReleaseEnvironment, Shas } from "./plan.ts";
import { readWebSha, verifyPublic } from "./probes.ts";

export async function requireDeployments(
  env: ReleaseEnvironment,
  token?: string,
): Promise<Deployments> {
  const deployments = await readDeployments(env, token);
  if (!deployments) throw new Error(`Could not identify active Worker deployments in ${env}`);
  return deployments;
}

/** Finds the commits of the active Workers from their own metadata, without a release record. */
export async function observeShas(
  env: ReleaseEnvironment,
  versions: Versions,
  token?: string,
): Promise<Shas> {
  const [relay, server, web] = await Promise.all([
    workerSha(env, "relay", versions.relay, token),
    workerSha(env, "server", versions.server, token),
    readWebSha(env),
  ]);
  if (relay !== server) {
    throw new Error("Active Relay and API Worker versions do not belong to the same release");
  }
  const shas = { service: relay, web };
  await verifyPublic(env, shas);
  return shas;
}
