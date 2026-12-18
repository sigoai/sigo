import { z } from "zod";

export const referencePart: z.ZodString = z.string().min(1).max(256);

export const terminalReferenceSchema: z.ZodObject<{
  environmentId: z.ZodString;
  coreId: z.ZodString;
  terminalId: z.ZodString;
}> = z.object({
  environmentId: referencePart,
  coreId: referencePart,
  terminalId: referencePart,
});
export type TerminalReference = z.infer<typeof terminalReferenceSchema>;

export function sameTerminalReference(a: TerminalReference, b: TerminalReference): boolean {
  return (
    a.environmentId === b.environmentId && a.coreId === b.coreId && a.terminalId === b.terminalId
  );
}

/** Terminal ID usable by the local herdr-core CLI, including a Machine target prefix when needed. */
export function formatTerminalId(terminalId: string, machineName?: string): string {
  return machineName && !terminalId.includes("/") ? `${machineName}/${terminalId}` : terminalId;
}
