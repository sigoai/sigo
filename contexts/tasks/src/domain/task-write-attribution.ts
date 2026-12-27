import { z } from "zod";

export const TASK_WRITE_VIA_LIMIT = 100;
export const TASK_WRITE_REASON_LIMIT = 200;
const lineBreak = /[\r\n\v\f\u0085\u2028\u2029]/u;

export const taskWriteViaSchema: z.ZodString = z
  .string()
  .max(TASK_WRITE_VIA_LIMIT)
  .refine((via) => via.trim().length > 0 && !lineBreak.test(via));

export const taskWriteReasonSchema: z.ZodString = z
  .string()
  .refine(
    (reason) =>
      reason.length <= TASK_WRITE_REASON_LIMIT * 2 &&
      Array.from(reason).length <= TASK_WRITE_REASON_LIMIT &&
      !lineBreak.test(reason),
  );

export const taskWriteAttributionSchema: z.ZodObject<{
  via: z.ZodOptional<typeof taskWriteViaSchema>;
  reason: z.ZodOptional<typeof taskWriteReasonSchema>;
}> = z
  .object({ via: taskWriteViaSchema.optional(), reason: taskWriteReasonSchema.optional() })
  .refine(({ via, reason }) => via !== undefined || reason === undefined);

export type TaskWriteAttribution = z.infer<typeof taskWriteAttributionSchema>;
