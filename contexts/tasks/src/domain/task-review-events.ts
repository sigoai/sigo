import { z } from "zod";

/** A person accepted a Delivery revision or asked for changes to it. The feedback is on the revision. */
export const reviewDecidedPayloadSchema: z.ZodObject<{
  revision: z.ZodNumber;
  decision: z.ZodEnum<{ accepted: "accepted"; changes_requested: "changes_requested" }>;
}> = z.object({
  revision: z.number().int().positive(),
  decision: z.enum(["accepted", "changes_requested"]),
});

export function formatReviewDecision(
  payload: z.infer<typeof reviewDecidedPayloadSchema> | undefined,
): string {
  const did = payload?.decision === "accepted" ? "accepted" : "asked for changes to";
  return `${did} ${payload ? `r${String(payload.revision)}` : "the result"}`;
}
