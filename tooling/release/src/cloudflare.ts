import { z } from "zod";

import { readRuntimeSha, type ReleaseEnvironment, TARGETS, type TargetName } from "./plan.ts";

const DEPLOYMENT_POLL_MS = 2_000;
const DEPLOYMENT_POLL_ATTEMPTS = 16;

export function accountId() {
  return z
    .string()
    .regex(/^[0-9a-f]{32}$/u)
    .parse(process.env["CLOUDFLARE_ACCOUNT_ID"]);
}

export function accountRequest(
  path: string,
  method: "GET" | "PUT" = "GET",
  body?: string,
  token = process.env["CLOUDFLARE_API_TOKEN"],
) {
  if (!token) throw new Error("A Cloudflare API token is required");
  return fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId()}/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body && { "Content-Type": "application/octet-stream" }),
    },
    ...(body && { body }),
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
}

export function workerName(target: TargetName, env: ReleaseEnvironment): string {
  return `sigo-${target}${env === "staging" ? "-staging" : ""}`;
}

const deployment = z.object({ id: z.string().min(1), version: z.string().min(1) });
export const deploymentsSchema = z.object({
  relay: deployment,
  server: deployment,
  web: deployment,
});
export type Deployments = z.infer<typeof deploymentsSchema>;

const deploymentsResponse = z.object({
  success: z.literal(true),
  result: z.object({
    deployments: z.array(
      z.object({
        id: z.string().min(1),
        versions: z.array(z.object({ version_id: z.string().min(1), percentage: z.number() })),
      }),
    ),
  }),
});
const scriptsResponse = z.object({
  success: z.literal(true),
  result: z.array(z.object({ id: z.string().min(1) })),
});

function readDeploymentEntries(env: ReleaseEnvironment, token?: string) {
  return Promise.all(
    TARGETS.map(async ({ name }) => {
      const response = await accountRequest(
        `workers/scripts/${workerName(name, env)}/deployments`,
        "GET",
        undefined,
        token,
      );
      if (response.status === 404) return [name, null] as const;
      if (!response.ok)
        throw new Error(`Reading ${env} ${name} deployments failed (HTTP ${response.status})`);
      const { result } = deploymentsResponse.parse(await response.json());
      const current = result.deployments[0];
      if (!current) return [name, null] as const;
      const [active] = current.versions;
      if (current.versions.length !== 1 || active?.percentage !== 100) {
        throw new Error(`${env} ${name} does not serve a single Worker version`);
      }
      return [name, { id: current.id, version: active.version_id }] as const;
    }),
  );
}

export async function readDeployments(
  env: ReleaseEnvironment,
  token?: string,
): Promise<Deployments | null> {
  const results = await readDeploymentEntries(env, token);
  const complete = deploymentsSchema.safeParse(Object.fromEntries(results));
  if (complete.success) return complete.data;
  if (results.some(([, active]) => active)) {
    throw new Error(`${env} has only a partial Worker deployment`);
  }

  // An unauthenticated or wrong endpoint response alone is insufficient evidence of empty production.
  const inventory = await accountRequest("workers/scripts", "GET", undefined, token);
  if (!inventory.ok)
    throw new Error(`Reading the Worker inventory failed (HTTP ${inventory.status})`);
  const { result } = scriptsResponse.parse(await inventory.json());
  const names = new Set(TARGETS.map(({ name }) => workerName(name, env)));
  if (result.some(({ id }) => names.has(id))) {
    throw new Error(`Could not identify active deployments for existing ${env} Workers`);
  }
  return null;
}

export async function waitForDeployments(
  env: ReleaseEnvironment,
  versions: Readonly<Record<TargetName, string>>,
  token?: string,
): Promise<Deployments> {
  for (let attempt = 1; ; attempt++) {
    const entries = await readDeploymentEntries(env, token);
    const mismatches = entries.filter(([name, active]) => active?.version !== versions[name]);
    if (mismatches.length === 0) return deploymentsSchema.parse(Object.fromEntries(entries));
    if (attempt === DEPLOYMENT_POLL_ATTEMPTS) {
      const details = mismatches.map(
        ([name, active]) =>
          `${name}: expected version ${versions[name]}, observed ${active?.version ?? "no active deployment"}`,
      );
      throw new Error(
        `The requested Worker version set is not active in ${env}: ${details.join("; ")}`,
      );
    }
    await new Promise((done) => setTimeout(done, DEPLOYMENT_POLL_MS));
  }
}

const versionResponse = z.object({ success: z.literal(true), result: z.unknown() });

export async function workerSha(
  env: ReleaseEnvironment,
  target: TargetName,
  version: string,
  token?: string,
): Promise<string> {
  const response = await accountRequest(
    `workers/scripts/${workerName(target, env)}/versions/${encodeURIComponent(version)}`,
    "GET",
    undefined,
    token,
  );
  if (!response.ok)
    throw new Error(`Reading ${env} ${target} release metadata failed (HTTP ${response.status})`);
  return readRuntimeSha(versionResponse.parse(await response.json()).result);
}

const bindingsResponse = z.object({
  success: z.literal(true),
  result: z.object({
    resources: z.object({
      // Only plain-text bindings carry `text`.
      bindings: z.array(
        z.object({ name: z.string(), type: z.string(), text: z.string().optional() }),
      ),
    }),
  }),
});

// Unreadable metadata is an error, never proof that a version lacks isolation.
export async function hasWorkspaceIsolation(
  env: ReleaseEnvironment,
  version: string,
  token?: string,
) {
  const response = await accountRequest(
    `workers/scripts/${workerName("server", env)}/versions/${encodeURIComponent(version)}`,
    "GET",
    undefined,
    token,
  );
  if (!response.ok)
    throw new Error(`Reading ${env} Workspace isolation failed (HTTP ${response.status})`);
  return bindingsResponse
    .parse(await response.json())
    .result.resources.bindings.some(
      (b) => b.name === "SIGO_WORKSPACE_ISOLATION" && b.type === "plain_text" && b.text === "1",
    );
}

// Check the immutable version, including on automatic rollback. An old API
// would bypass both the route and the admission journal on every request.
export async function requireWorkspaceIsolation(env: ReleaseEnvironment, version: string) {
  if (!(await hasWorkspaceIsolation(env, version)))
    throw new Error("Rollback blocked. Verify Workspace isolation on the destination API version.");
}

// The independent scheduler alone may write this bucket. Release credentials
// can read health but cannot inspect content, replace backups or sign points.
export async function workspaceCoverage(env: ReleaseEnvironment, token?: string) {
  const suffix = env === "staging" ? "-staging" : "";
  const response = await accountRequest(
    "r2/buckets/sigo-workspace-coverage" + suffix + "/objects/coverage.json",
    "GET",
    undefined,
    token,
  );
  if (!response.ok) return `HTTP ${response.status}`;
  const coverage = z
    .strictObject({
      environment: z.literal(env),
      ready: z.boolean(),
      capturedAt: z.int().positive(),
    })
    .safeParse(await response.json().catch(() => null));
  if (!coverage.success) return "invalid coverage record";
  if (!coverage.data.ready) return "scheduler reports incomplete coverage";
  const now = Date.now();
  if (coverage.data.capturedAt > now) return "future timestamp";
  if (now - coverage.data.capturedAt >= 15 * 60000) return "stale coverage";
  return "ready";
}

export async function requireWorkspaceCoverage(env: ReleaseEnvironment, token: string) {
  const status = await workspaceCoverage(env, token);
  if (status !== "ready")
    throw new Error(
      `Workspace backup unverifiable in ${env} (${status}). Resolve the coverage incident and verify a new export before applying migrations.`,
    );
}

export async function inspectWorkspaceCoverage() {
  const inventory = await accountRequest("workers/scripts");
  if (!inventory.ok) throw new Error(`Worker inventory failed (HTTP ${inventory.status})`);
  const { result } = scriptsResponse.parse(await inventory.json());
  const workers = new Set(result.map(({ id }) => id));
  for (const env of ["staging", "production"] as const) {
    const suffix = env === "staging" ? "-staging" : "";
    console.log(
      JSON.stringify({
        environment: env,
        backups: workers.has("sigo-workspace-backups" + suffix),
        files: workers.has("sigo-workspace-files" + suffix),
        coverage: await workspaceCoverage(env),
      }),
    );
  }
}
