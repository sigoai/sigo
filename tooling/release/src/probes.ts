// Public version probes and smoke checks for the official Service release.
import { ORIGINS, reportsSha, TARGETS, type ReleaseEnvironment } from "./plan.ts";
import { requestPublic } from "./smoke.ts";

const PROBE_TIMEOUT_MS = 180_000;
const PROBE_INTERVAL_MS = 5_000;

export async function probeSha(url: string, sha: string): Promise<boolean> {
  const response = await requestPublic(url);
  const body: unknown = response.ok ? await response.json() : undefined;
  return reportsSha(body, sha);
}

export async function waitForSha(url: string, sha: string) {
  const deadline = Date.now() + PROBE_TIMEOUT_MS;
  let last = "no response";
  while (Date.now() < deadline) {
    try {
      if (await probeSha(url, sha)) return;
      last = "different or unavailable version";
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((done) => setTimeout(done, PROBE_INTERVAL_MS));
  }
  throw new Error(
    `${url} did not report ${sha} within ${PROBE_TIMEOUT_MS / 1000}s (last: ${last})`,
  );
}

export async function probesMatch(env: ReleaseEnvironment, sha: string) {
  const matches = await Promise.all(
    TARGETS.map((target) => probeSha(target.probe(ORIGINS[env]), sha)),
  );
  return matches.every(Boolean);
}

export async function verifyPublic(env: ReleaseEnvironment, sha: string) {
  if (!(await probesMatch(env, sha))) {
    throw new Error(`Public ${env} probes disagree with Worker release metadata`);
  }
}

export async function confirmEmpty(env: ReleaseEnvironment) {
  const statuses = await Promise.all(
    TARGETS.map(async (target) => {
      const response = await requestPublic(target.probe(ORIGINS[env]));
      await response.body?.cancel();
      return response.status;
    }),
  );
  if (!statuses.every((status) => status === 404)) {
    throw new Error(`Could not confirm empty ${env} from the public origins`);
  }
}
