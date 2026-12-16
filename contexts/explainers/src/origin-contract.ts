import { z } from "zod";

export const explainerCommitSchema: z.ZodString = z
  .string()
  .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
export const explainerRepositoryIdentitySchema: z.ZodString = z.string().regex(/^[a-f0-9]{64}$/);
export const MAX_EXPLAINER_SOURCE_FILES = 128;

export const explainerSourcePathSchema: z.ZodType<string, string> = z
  .string()
  .min(1)
  .max(1024)
  .refine((path) => {
    if (
      path.includes("\\") ||
      /^[a-z]:/i.test(path) ||
      /\p{Surrogate}/u.test(path) ||
      new TextEncoder().encode(path).length > 1024
    ) {
      return false;
    }
    return path.split("/").every((part) => {
      if (!part || part === "." || part === ".." || part.toLowerCase() === ".git") return false;
      return Array.from(part).every((character) => {
        const code = character.charCodeAt(0);
        return code >= 32 && code !== 127;
      });
    });
  }, "Expected a bounded, literal repository-relative file path.");

export const explainerSourceFilesSchema: z.ZodType<string[], string[]> = z
  .array(explainerSourcePathSchema)
  .min(1)
  .max(MAX_EXPLAINER_SOURCE_FILES)
  .refine((paths) => new Set(paths).size === paths.length, "Expected unique source files.");

const originId = z.string().min(1).max(256);

export interface ExplainerOrigin {
  environmentId?: string | undefined;
  terminal?: { coreId: string; address: string } | undefined;
  conversation?: { agent: "claude-code" | "codex"; id: string } | undefined;
  repository?:
    | {
        root: string;
        commit: string;
        identity?: string | undefined;
        sourceFiles?: string[] | undefined;
      }
    | undefined;
}

export const explainerOriginSchema: z.ZodType<ExplainerOrigin, ExplainerOrigin> = z.object({
  environmentId: originId.optional(),
  terminal: z.object({ coreId: originId, address: originId }).optional(),
  conversation: z.object({ agent: z.enum(["claude-code", "codex"]), id: originId }).optional(),
  repository: z
    .object({
      root: z.string().min(1).max(4096),
      commit: explainerCommitSchema,
      identity: explainerRepositoryIdentitySchema.optional(),
      sourceFiles: explainerSourceFilesSchema.optional(),
    })
    .optional(),
});
