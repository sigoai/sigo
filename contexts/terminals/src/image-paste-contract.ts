import { z } from "zod";

// Single-file limit in herdr-core 0.1.22. Each encoded chunk still stays under the desktop protocol's 64 KiB request limit.
export const MAX_TERMINAL_IMAGE_BYTES: number = 8 * 1024 * 1024;
export const TERMINAL_IMAGE_CHUNK_BYTES: number = 32 * 1024;
export const TERMINAL_IMAGE_MACHINE_PUT_TIMEOUT_MS: number = 30_000;
export const terminalImageTypes = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export const terminalImageTypeSchema: z.ZodEnum<{
  [Type in (typeof terminalImageTypes)[number]]: Type;
}> = z.enum(terminalImageTypes);
export type TerminalImageType = z.infer<typeof terminalImageTypeSchema>;
