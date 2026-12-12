import { z } from "zod";

export const NATIVE_OPERATION_APPROVAL_FEATURE = "native-operation-approval";

export const CLI_TERMINAL_ATTACH_PATH = "/cli/terminal/attach";

export const nativeCallerSchema: z.ZodNullable<
  z.ZodObject<{
    pid: z.ZodNumber;
    uid: z.ZodNumber;
    started: z.ZodString;
  }>
> = z
  .strictObject({
    pid: z.number().int().positive().max(0x7fff_ffff),
    uid: z.number().int().nonnegative().max(0xffff_ffff),
    started: z.string().min(1).max(32),
  })
  .nullable();

export type NativeCaller = z.infer<typeof nativeCallerSchema>;

export function nativeCallEnvelope<T extends z.ZodType>(
  command: T,
): z.ZodObject<{ caller: typeof nativeCallerSchema; command: T }> {
  return z.strictObject({ caller: nativeCallerSchema, command });
}
