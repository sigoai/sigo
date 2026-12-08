import { z } from "zod";

// Account.environmentQuota: max environments per account, enforced when registering an EnvironmentLink.
// Uses static config until billing exists (domain model section 8); phones and browsers do not count toward the quota.

/** Maximum environments per account when unconfigured. */
const DEFAULT_ENVIRONMENT_QUOTA = 3;

const quotaSchema = z.object({
  SIGO_ENVIRONMENT_QUOTA: z
    .string()
    .regex(/^\d{1,4}$/)
    .transform(Number)
    .optional(),
});

/** Read the environment quota from Worker env vars; falls back to the default when missing or invalid. */
export function readEnvironmentQuota(env: unknown): number {
  const parsed = quotaSchema.safeParse(env);
  return (
    (parsed.success ? parsed.data.SIGO_ENVIRONMENT_QUOTA : undefined) ?? DEFAULT_ENVIRONMENT_QUOTA
  );
}
