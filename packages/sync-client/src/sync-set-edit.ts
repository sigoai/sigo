import { z } from "zod";

const syncSetMemberSchema: z.ZodUnion<[z.ZodString, z.ZodNumber, z.ZodBoolean, z.ZodNull]> =
  z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const syncSetEditSchema: z.ZodObject<{
  field: z.ZodString;
  add: z.ZodOptional<z.ZodArray<typeof syncSetMemberSchema>>;
  remove: z.ZodOptional<z.ZodArray<typeof syncSetMemberSchema>>;
}> = z.object({
  field: z.string().min(1),
  add: z.array(syncSetMemberSchema).optional(),
  remove: z.array(syncSetMemberSchema).optional(),
});

export type SyncSetEdit = Readonly<{
  field: string;
  add?: readonly z.infer<typeof syncSetMemberSchema>[] | undefined;
  remove?: readonly z.infer<typeof syncSetMemberSchema>[] | undefined;
}>;

export function applySetEdit(
  row: Record<string, unknown>,
  edit: SyncSetEdit,
): Record<string, unknown> {
  const current = row[edit.field];
  if (!Array.isArray(current)) return row;

  const members = new Set<unknown>(current);
  for (const member of edit.remove ?? []) members.delete(member);
  for (const member of edit.add ?? []) members.add(member);
  return { ...row, [edit.field]: [...members] };
}
