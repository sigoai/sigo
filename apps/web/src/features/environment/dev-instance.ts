// Metadata passed by the `pnpm dev` dev server (SIGO-161) via `VITE_SIGO_DEV_*`: local Environment ID and
// instance name. Populated only in the Vite dev server; folded away in production builds where `import.meta.env.DEV` is false.

const env = import.meta.env;

/** Dev instance: worktree name and branch; undefined outside `pnpm dev`. */
export const devInstance: { name: string; branch: string | undefined } | undefined =
  env.DEV && env.VITE_SIGO_DEV_INSTANCE
    ? { name: env.VITE_SIGO_DEV_INSTANCE, branch: env.VITE_SIGO_DEV_BRANCH }
    : undefined;

/**
 * Local Environment ID proxied by the dev server: the SPA shell is rendered by Vite rather than Host daemon,
 * so the root route writes the matching `<meta name="sigo-local-environment">` tag into head from this.
 */
export const devLocalEnvironment: string | undefined = env.DEV
  ? env.VITE_SIGO_DEV_LOCAL_ENVIRONMENT
  : undefined;
