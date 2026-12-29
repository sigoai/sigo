// Public version probes and smoke checks for the official Service release.
import {
  ORIGINS,
  reportedSha,
  shaSchema,
  TARGETS,
  type ReleaseEnvironment,
  type Shas,
} from "./plan.ts";
import { requestPublic } from "./smoke.ts";

const PROBE_TIMEOUT_MS = 180_000;
const PROBE_INTERVAL_MS = 5_000;

async function readSha(url: string): Promise<string | undefined> {
  const response = await requestPublic(url);
  const body: unknown = response.ok ? await response.json() : undefined;
  return reportedSha(body);
}

/** The static Web site has no runtime metadata, so its public version file names its commit. */
export async function readWebSha(env: ReleaseEnvironment): Promise<string> {
  const sha = shaSchema.safeParse(await readSha(`${ORIGINS[env].web}/version.json`));
  if (!sha.success) throw new Error(`Public ${env} Web does not report its commit`);
  return sha.data;
}

export async function waitForSha(url: string, sha: string) {
  const deadline = Date.now() + PROBE_TIMEOUT_MS;
  let last = "no response";
  while (Date.now() < deadline) {
    try {
      if ((await readSha(url)) === sha) return;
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

/** Whether every public origin of the units in `shas` reports the commit given for it. */
export async function probesMatch(env: ReleaseEnvironment, shas: Partial<Shas>) {
  const matches = await Promise.all(
    TARGETS.map(async ({ unit, probe }) => {
      const sha = shas[unit];
      return sha === undefined || (await readSha(probe(ORIGINS[env]))) === sha;
    }),
  );
  return matches.every(Boolean);
}

export async function verifyPublic(env: ReleaseEnvironment, shas: Partial<Shas>) {
  if (!(await probesMatch(env, shas))) {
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
