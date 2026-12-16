import { z } from "zod";

import { publicExplainerCopySchema, type PublicExplainerCopy } from "./public-link-contract.ts";

export const publicReportReasons = {
  impersonation: "It pretends to be someone else",
  privacy: "It shows private information",
  harm: "It is harmful or illegal",
  other: "Something else",
} as const;

export const PUBLIC_REPORT_DETAILS_LIMIT = 1000;
interface PublicReport {
  slug: string;
  projection: string;
  reason: keyof typeof publicReportReasons;
  details: string;
}
export const publicReportSchema: z.ZodType<PublicReport> = z.strictObject({
  slug: z.uuid(),
  projection: z.uuid(),
  reason: z.enum(["impersonation", "privacy", "harm", "other"]),
  details: z.string().trim().max(PUBLIC_REPORT_DETAILS_LIMIT),
});

interface PublicReportProjection extends PublicExplainerCopy {
  projection: string;
  removalKey: string;
}
export const publicReportProjectionSchema: z.ZodType<PublicReportProjection> =
  publicExplainerCopySchema.and(
    z.object({
      projection: z.uuid(),
      removalKey: z.string().regex(/^[a-f0-9]{64}$/),
    }),
  );

export const publicReportRoutingSchema: z.ZodType<{ accountId: string; explainerId: string }> =
  z.object({
    accountId: z.string().min(1),
    explainerId: z.uuid(),
  });

export const removedPublicProjectionSchema: z.ZodType<{ removed: true }> = z.strictObject({
  removed: z.literal(true),
});

export type PublicReportResult = "accepted" | "stale" | "invalid" | "limited" | "unavailable";

export interface PublicReportIntake {
  submit(input: PublicReport, source: string): Promise<PublicReportResult>;
}

export const publicRemovalKey = (key: string): string => `removed/${key}`;
export const publicRoutingKey = (slug: string): string => `public-routing/${slug}`;
