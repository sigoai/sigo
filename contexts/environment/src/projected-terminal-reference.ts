import { z } from "zod";

/** Shared bounded reference identifier used across projected stream shapes. */
export const referencePart: z.ZodString = z.string().min(1).max(128);
