import { z } from "zod";

/** Primitive wire fields shared by the layout document and intent schemas. */
export const id: z.ZodString = z.string().min(1).max(256);
export const name: z.ZodString = z.string().trim().min(1).max(100);
export const version: z.ZodNumber = z.number().int().nonnegative();
