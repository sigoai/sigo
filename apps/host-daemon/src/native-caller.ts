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

/** An older active Streams worker may forward reads without caller evidence. */
export function readNativeCall<T extends z.ZodType>(
  schema: T,
  body: unknown,
  legacyAllowed: (command: z.output<T>) => boolean,
): { caller: NativeCaller; command: z.output<T> } | undefined {
  const envelope = nativeCallEnvelope(z.unknown()).safeParse(body);
  if (envelope.success) {
    const command = schema.safeParse(envelope.data.command);
    return command.success ? { caller: envelope.data.caller, command: command.data } : undefined;
  }
  const legacy = schema.safeParse(body);
  return legacy.success && legacyAllowed(legacy.data)
    ? { caller: null, command: legacy.data }
    : undefined;
}
