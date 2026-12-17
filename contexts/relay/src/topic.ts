import { z } from "zod";

export const topicCursorSchema: z.ZodObject<{ generation: z.ZodGUID; seq: z.ZodNumber }> = z.object(
  { generation: z.guid(), seq: z.number().int().positive() },
);

/** The last applied publication within one generation of one topic. */
export type TopicCursor = z.infer<typeof topicCursorSchema>;

export interface TopicState<Value> {
  readonly value?: Value;
  readonly cursor?: TopicCursor;
  readonly live: boolean;
  readonly unavailable?: boolean;
}

export type TopicPublication<Value> =
  | { kind: "caught-up"; cursor: TopicCursor }
  | { kind: "snapshot"; cursor: TopicCursor; apply(): Value }
  | { kind: "changes"; from: TopicCursor; cursor: TopicCursor; apply(before: Value): Value };

/** Topics of one method are shared only by subscribers that pass the same parameters. */
export function topicKey(
  method: { readonly path: string },
  parameters: Readonly<Record<string, unknown>> = {},
): string {
  return JSON.stringify([method.path, parameters]);
}

export const topicRequestSchema: z.ZodObject<{
  subscription: z.ZodLiteral<true>;
  cursor: z.ZodOptional<typeof topicCursorSchema>;
}> = z.object({
  subscription: z.literal(true),
  cursor: topicCursorSchema.optional(),
});
