// Payload manifest emitted by `throughput.ts prepare` and consumed by the comparison suites.
import { z } from "zod";

export const payloadManifestSchema = z.object({
  seq: z.object({ script: z.string(), bytes: z.number() }),
  cjk: z.object({ script: z.string(), bytes: z.number() }),
  loop: z.object({ script: z.string() }),
  ptyLog: z.string(),
});

export type PayloadManifest = z.infer<typeof payloadManifestSchema>;
