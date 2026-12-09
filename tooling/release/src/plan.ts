import { z } from "zod";

/** Release environments of the official Service (ADR-0040). Each has its own Workers, D1 database, and R2 bucket. */
export const releaseEnvironmentSchema = z.enum(["staging", "production"]);
export type ReleaseEnvironment = z.infer<typeof releaseEnvironmentSchema>;

export interface Origins {
  readonly web: string;
  readonly api: string;
  readonly relay: string;
}

/** Public origins per environment; must match the custom domains in each Worker's `wrangler.jsonc` `env.<name>` block. */
export const ORIGINS: Readonly<Record<ReleaseEnvironment, Origins>> = {
  production: {
    web: "https://sigo.sh",
    api: "https://api.sigo.sh",
    relay: "https://relay.sigo.sh",
  },
  staging: {
    web: "https://staging.sigo.sh",
    api: "https://api.staging.sigo.sh",
    relay: "https://relay.staging.sigo.sh",
  },
};

export type TargetName = "relay" | "server" | "web";

export interface Target {
  readonly name: TargetName;
  /** Workspace directory holding the target's `wrangler.jsonc`. */
  readonly directory: string;
  /** Whether the Worker runs code that reads `SIGO_RELEASE_SHA` / `SIGO_RELEASE` vars (the static Web site does not). */
  readonly runtimeVars: boolean;
  /** URL whose JSON body reports the deployed `sha`. */
  readonly probe: (origins: Origins) => string;
}

/**
 * Deploy order. Relay goes first because the API binds its private `RelayControl` entrypoint; the API follows; the
 * static Web site goes last so it never points users at an API or Relay that is not live yet. Rollback runs in reverse.
 */
export const TARGETS: readonly Target[] = [
  {
    name: "relay",
    directory: "apps/relay",
    runtimeVars: true,
    probe: (origins) => `${origins.relay}/version`,
  },
  {
    name: "server",
    directory: "apps/server",
    runtimeVars: true,
    probe: (origins) => `${origins.api}/version`,
  },
  {
    name: "web",
    directory: "apps/web",
    runtimeVars: false,
    probe: (origins) => `${origins.web}/version.json`,
  },
];

/** Workspace directory whose `wrangler.jsonc` owns the shared D1 database and its migrations. */
export const MIGRATIONS_DIRECTORY = "apps/server";

const deploymentStatusSchema = z.object({
  versions: z.array(z.object({ version_id: z.string().min(1), percentage: z.number() })).min(1),
});

/**
 * Reads the version serving 100% of traffic from `wrangler deployments status --json`. Returns undefined when the
 * Worker has no deployment yet (first release) or traffic is split, so rollback then has nothing safe to restore.
 */
export function readActiveVersion(json: string): string | undefined {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return undefined;
  }
  const parsed = deploymentStatusSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const [only, ...rest] = parsed.data.versions;
  return only && rest.length === 0 && only.percentage === 100 ? only.version_id : undefined;
}

const versionBodySchema = z.object({ sha: z.string() });

/** True when a probe response body reports the commit being released. */
export function reportsSha(body: unknown, sha: string): boolean {
  const parsed = versionBodySchema.safeParse(body);
  return parsed.success && parsed.data.sha === sha;
}

/** A full 40-character commit SHA; short or symbolic refs are rejected so probes compare exactly. */
export const shaSchema = z.string().regex(/^[0-9a-f]{40}$/u, "expected a 40-character commit SHA");

const versionBindingsSchema = z.object({
  resources: z.object({
    bindings: z.array(
      z.object({ name: z.string(), type: z.string(), text: z.string().optional() }),
    ),
  }),
});

/** Reads the commit assigned to a particular version of the Relay or API Worker. */
export function readRuntimeSha(json: string): string {
  const metadata: unknown = JSON.parse(json);
  const { resources } = versionBindingsSchema.parse(metadata);
  const releaseSha = resources.bindings.find(
    (binding) => binding.name === "SIGO_RELEASE_SHA" && binding.type === "plain_text",
  );
  return shaSchema.parse(releaseSha?.text);
}
