import { z } from "zod";

import { MAX_CORE_SOCKET_PATH } from "./core.ts";

const repositoryPath = z.string().min(1).max(MAX_CORE_SOCKET_PATH);
const repositoryBranch = z.string().min(1).max(256).nullable();

type RepositoryWorktreeSchema = z.ZodObject<{
  path: z.ZodString;
  branch: z.ZodNullable<z.ZodString>;
  head: z.ZodDefault<z.ZodNullable<z.ZodString>>;
}>;
type RepositoryCheckoutSchema = z.ZodObject<{
  path: z.ZodString;
  branch: z.ZodNullable<z.ZodString>;
  head: z.ZodDefault<z.ZodNullable<z.ZodString>>;
  behind: z.ZodNullable<z.ZodNumber>;
  linked: z.ZodBoolean;
}>;
type RepositoryProjectionSchema = z.ZodObject<{
  commonDir: z.ZodString;
  branch: z.ZodNullable<z.ZodString>;
  head: z.ZodNullable<z.ZodString>;
  behind: z.ZodNullable<z.ZodNumber>;
  worktrees: z.ZodArray<RepositoryWorktreeSchema>;
  checkout: RepositoryCheckoutSchema;
}>;

/**
 * A repository worktree: checkout directory, current branch (null on detached HEAD or bare repo), and 7-char short HEAD commit.
 * UI displays `head` instead of branch name when HEAD is detached.
 */
export const repositoryWorktreeSchema: RepositoryWorktreeSchema = z.object({
  path: repositoryPath,
  branch: repositoryBranch,
  head: repositoryBranch.default(null),
});
export type RepositoryWorktree = z.infer<typeof repositoryWorktreeSchema>;

/**
 * Checkout where a Space lives (SIGO-198): which worktree contains the first terminal's cwd (or the Space folder if unavailable).
 * `path` is that worktree's root; `linked` is true for a linked worktree when the repo has a main checkout; `branch`/`head`/`behind`
 * belong to this checkout, not the main worktree. Repository identity is keyed by `commonDir` (Git common dir) and owning target.
 */
export const repositoryCheckoutSchema: RepositoryCheckoutSchema = z.object({
  path: repositoryPath,
  branch: repositoryBranch,
  head: repositoryBranch.default(null),
  behind: z.number().int().nonnegative().nullable(),
  linked: z.boolean(),
});
export type RepositoryCheckout = z.infer<typeof repositoryCheckoutSchema>;

/**
 * Repository projection for a Space (ADR-0009): computed by Environment via read-only git and delivered with layout projection.
 * `commonDir` is the repository identity (Git common dir); `branch`, `head`, `behind` describe the main worktree;
 * `checkout` holds the branch, short commit, and behind count of the Space's actual checkout (SIGO-198);
 * `worktrees` lists all worktrees from `git worktree list`, with the main worktree first.
 */
export const repositoryProjectionSchema: RepositoryProjectionSchema = z.object({
  commonDir: repositoryPath,
  branch: repositoryBranch,
  head: z.string().min(1).max(64).nullable(),
  behind: z.number().int().nonnegative().nullable(),
  worktrees: z.array(repositoryWorktreeSchema),
  checkout: repositoryCheckoutSchema,
});
export type RepositoryProjection = z.infer<typeof repositoryProjectionSchema>;

export const WORKTREE_CATALOG_PATH = "/api/worktrees/catalog";
export const WORKTREE_ENTER_PATH = "/api/worktrees/enter";

const checkoutScopeSchema: z.ZodObject<{
  commonDir: z.ZodString;
  checkout: z.ZodString;
}> = z.object({ commonDir: repositoryPath, checkout: repositoryPath });
export type WorktreeSource = z.infer<typeof checkoutScopeSchema>;
const worktreeSpaceSchema = z.object({
  coreId: z.string().min(1).max(256),
  spaceId: z.string().min(1).max(256),
});
const worktreeBranchSchema = z.string().min(1).max(255);
const worktreeBranchPlanSchema: z.ZodObject<{
  kind: z.ZodEnum<{
    open: "open";
    "existing-branch": "existing-branch";
    "new-branch": "new-branch";
  }>;
  path: z.ZodString;
}> = z.object({
  kind: z.enum(["open", "existing-branch", "new-branch"]),
  path: repositoryPath,
});
export type WorktreeBranchPlan = z.infer<typeof worktreeBranchPlanSchema>;

const worktreeChoiceSchema: z.ZodType<
  { kind: "open"; path: string } | { kind: "branch"; branch: string; expected: WorktreeBranchPlan }
> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("open"), path: repositoryPath }),
  z.object({
    kind: z.literal("branch"),
    branch: worktreeBranchSchema,
    expected: worktreeBranchPlanSchema,
  }),
]);
export type WorktreeChoice = z.infer<typeof worktreeChoiceSchema>;

export const worktreeCatalogRequestSchema: z.ZodType<{
  coreId: string;
  spaceId: string;
  source?: WorktreeSource | undefined;
  branch?: string | undefined;
}> = worktreeSpaceSchema.extend({
  source: checkoutScopeSchema.optional(),
  branch: worktreeBranchSchema.optional(),
});

export const worktreeEnterRequestSchema: z.ZodType<{
  coreId: string;
  spaceId: string;
  source: WorktreeSource;
  choice: WorktreeChoice;
}> = worktreeSpaceSchema.extend({
  source: checkoutScopeSchema,
  choice: worktreeChoiceSchema,
});

const worktreeIntentSchema: z.ZodType<
  { kind: "invalid" } | { kind: "conflict"; path: string } | WorktreeBranchPlan
> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("invalid") }),
  z.object({ kind: z.literal("conflict"), path: repositoryPath }),
  z.object({ kind: z.literal("open"), path: repositoryPath }),
  z.object({ kind: z.literal("existing-branch"), path: repositoryPath }),
  z.object({ kind: z.literal("new-branch"), path: repositoryPath }),
]);
export type WorktreeIntent = z.infer<typeof worktreeIntentSchema>;

const catalogCheckoutSchema: z.ZodType<
  RepositoryWorktree & { space?: { id: string; name: string } | undefined }
> = repositoryWorktreeSchema.extend({
  space: z.object({ id: z.string(), name: z.string() }).optional(),
});
export type WorktreeCatalog =
  | { kind: "not-git" }
  | {
      kind: "repository";
      source: WorktreeSource;
      main: string;
      checkouts: z.infer<typeof catalogCheckoutSchema>[];
      intent?: WorktreeIntent | undefined;
    };

export const worktreeCatalogSchema: z.ZodType<WorktreeCatalog> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("not-git") }),
  z.object({
    kind: z.literal("repository"),
    source: checkoutScopeSchema,
    main: repositoryPath,
    checkouts: z.array(catalogCheckoutSchema),
    intent: worktreeIntentSchema.optional(),
  }),
]);
