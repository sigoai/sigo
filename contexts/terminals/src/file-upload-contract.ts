import { z } from "zod";

export const MAX_TERMINAL_UPLOAD_PATH_BYTES = 4096;

export const terminalUploadNameSchema: z.ZodString = z
  .string()
  .refine(
    (name) =>
      name.length > 0 &&
      name !== "." &&
      name !== ".." &&
      !/[\p{Cc}/\\]/u.test(name) &&
      new TextEncoder().encode(name).length <= 255,
  );
