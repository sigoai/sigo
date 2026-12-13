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
}

export type TopicPublication<Value> =
  | { kind: "caught-up"; cursor: TopicCursor }
  | { kind: "snapshot"; cursor: TopicCursor; apply(): Value }
  | { kind: "changes"; from: TopicCursor; cursor: TopicCursor; apply(before: Value): Value };

export interface ChannelTopic<Value> {
  readonly path: string;
  readonly early?: boolean;
  parse(frame: unknown): TopicPublication<Value>;
}
