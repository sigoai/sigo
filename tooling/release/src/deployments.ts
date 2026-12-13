// Worker deployment lookup and release metadata checks.
import type { Versions } from "./baseline.ts";
import { readDeployments, workerSha, type Deployments } from "./cloudflare.ts";
import type { ReleaseEnvironment } from "./plan.ts";

export async function requireDeployments(
  env: ReleaseEnvironment,
  token?: string,
): Promise<Deployments> {
  const deployments = await readDeployments(env, token);
  if (!deployments) throw new Error(`Could not identify active Worker deployments in ${env}`);
  return deployments;
}

export async function workerReleaseSha(
  env: ReleaseEnvironment,
  versions: Versions,
  token?: string,
) {
  const [relay, server] = await Promise.all([
    workerSha(env, "relay", versions.relay, token),
    workerSha(env, "server", versions.server, token),
  ]);
  if (relay !== server) {
    throw new Error("Active Relay and API Worker versions do not belong to the same release");
  }
  return relay;
}
