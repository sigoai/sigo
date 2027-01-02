import { z } from "zod";

export const PROJECT_EVIDENCE_COLLECTION = "project_evidence";
export const ADD_EVIDENCE_MUTATION = "projects.addEvidence";
export const REMOVE_EVIDENCE_MUTATION = "projects.removeEvidence";

type Identity = { id: z.ZodUUID; projectId: z.ZodUUID; outcomeId: z.ZodUUID };
const identity: Identity = { id: z.uuid(), projectId: z.uuid(), outcomeId: z.uuid() };
export const evidenceIdentitySchema: z.ZodObject<typeof identity, z.core.$strict> =
  z.strictObject(identity);

const text = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  .regex(/^[^\p{Cc}\p{Cf}\p{Cs}]+$/u);
type DocumentFields = { kind: z.ZodLiteral<"document">; documentId: z.ZodUUID };
type LinkFields = { kind: z.ZodLiteral<"link">; url: z.ZodURL };
type CheckFields = { kind: z.ZodLiteral<"check">; command: z.ZodString; summary: z.ZodString };
type EvidenceSchema<T extends Identity> = z.ZodDiscriminatedUnion<
  [
    z.ZodObject<T & DocumentFields, z.core.$strict>,
    z.ZodObject<T & LinkFields, z.core.$strict>,
    z.ZodObject<T & CheckFields, z.core.$strict>,
  ]
>;
const document: DocumentFields = { kind: z.literal("document"), documentId: z.uuid() };
const link: LinkFields = {
  kind: z.literal("link"),
  url: z
    .url({ protocol: /^https?$/ })
    .max(2048)
    .refine((value) => {
      const url = URL.parse(value);
      return url && !url.username && !url.password && !/[\s\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
    }),
};
const check: CheckFields = { kind: z.literal("check"), command: text, summary: text };
export const addEvidenceInputSchema: EvidenceSchema<Identity> = z.discriminatedUnion("kind", [
  z.strictObject({ ...identity, ...document }),
  z.strictObject({ ...identity, ...link }),
  z.strictObject({ ...identity, ...check }),
]);
export type AddEvidenceInput = z.infer<typeof addEvidenceInputSchema>;

type Row = Identity & { createdAt: z.ZodNumber; createdBy: z.ZodString };
const row: Row = {
  ...identity,
  createdAt: z.number().int().nonnegative(),
  createdBy: z.string().min(1).max(128),
};
export const projectEvidenceSchema: EvidenceSchema<Row> = z.discriminatedUnion("kind", [
  z.strictObject({ ...row, ...document }),
  z.strictObject({ ...row, ...link }),
  z.strictObject({ ...row, ...check }),
]);
export type ProjectEvidence = z.infer<typeof projectEvidenceSchema>;
/** Activity captures the labels at the time of each change, independently of the live evidence. */
export const projectEvidenceEventSchema: z.ZodObject<{
  evidence: typeof projectEvidenceSchema;
  outcomeSentence: z.ZodString;
  documentTitle: z.ZodOptional<z.ZodString>;
}> = z.object({
  evidence: projectEvidenceSchema,
  outcomeSentence: z.string(),
  documentTitle: z.string().optional(),
});
export const evidenceResultSchema: z.ZodObject<{ evidence: typeof projectEvidenceSchema }> =
  z.object({ evidence: projectEvidenceSchema });
