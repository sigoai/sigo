import { z } from "zod";

export const EXPLAINER_LIST = "list";

export const explainerSearchSchema = z.object({
  explainers: z
    .union([z.literal(EXPLAINER_LIST), z.uuid()])
    .optional()
    .catch(undefined),
});

export function explainerLink(id: string = EXPLAINER_LIST) {
  return {
    to: ".",
    search: ({ core, service, space }: Record<string, unknown>) => ({
      core,
      service: typeof service === "string" ? service : undefined,
      space,
      explainers: id,
    }),
  } as const;
}

export function closeExplainerLink() {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => ({ ...previous, explainers: undefined }),
  } as const;
}
