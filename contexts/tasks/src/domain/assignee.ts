import { z } from "zod";

export const taskAssigneeSchema: z.ZodNullable<
  z.ZodDiscriminatedUnion<
    [
      z.ZodObject<{ kind: z.ZodLiteral<"member">; accountId: z.ZodString }>,
      z.ZodObject<{ kind: z.ZodLiteral<"bot">; botId: z.ZodString }>,
    ]
  >
> = z
  .discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("member"), accountId: z.string().min(1).max(128) }),
    z.strictObject({ kind: z.literal("bot"), botId: z.string().min(1).max(128) }),
  ])
  .nullable();

export type TaskAssignee = z.infer<typeof taskAssigneeSchema>;

export function memberAssignee(accountId: string | null): TaskAssignee {
  return accountId === null ? null : { kind: "member", accountId };
}

export function assigneeAccountId(assignee: TaskAssignee): string | null {
  return assignee?.kind === "member" ? assignee.accountId : null;
}

export function sameAssignee(left: TaskAssignee, right: TaskAssignee): boolean {
  if (left === null || right === null) return left === right;
  return left.kind === "member"
    ? right.kind === "member" && left.accountId === right.accountId
    : right.kind === "bot" && left.botId === right.botId;
}

export const TASK_ASSIGNEE_ME = "me";

export type TaskAssigneeFilter = TaskAssignee | typeof TASK_ASSIGNEE_ME;

export function resolveAssigneeFilter(
  filters: readonly TaskAssigneeFilter[] | undefined,
  currentAccountId: string | null,
  ownBotIds: readonly string[] = [],
): TaskAssignee[] | undefined {
  return filters?.flatMap((value): TaskAssignee[] => {
    if (value !== TASK_ASSIGNEE_ME) return [value];
    if (!currentAccountId) return [];
    return [
      memberAssignee(currentAccountId),
      ...ownBotIds.map((botId) => ({ kind: "bot" as const, botId })),
    ];
  });
}
