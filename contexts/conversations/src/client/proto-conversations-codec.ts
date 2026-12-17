import {
  AnswerQuestionSchema,
  ChannelRequestSchema,
  CloseConversationSchema,
  ConversationResumeSchema,
  ConversationTerminalRefSchema,
  createProto,
  DisplayMessageKind,
  DisplayMode,
  DisplayResumeSchema,
  ImageCancelSchema,
  ImageSliceSchema,
  ListCommandsSchema,
  LoadOlderSchema,
  OpenConversationSchema,
  ReadSuggestionSchema,
  SendMessageSchema,
  SetConfigSchema,
  StopTurnSchema,
  TopicCursorSchema,
  type ProtoConversationsChannelRequest,
  type ProtoConversationsChannelResponse,
} from "@sigo/daemon-protocol";

import { conversationsRequestSchema, type ConversationsResponse } from "../contract.ts";
import {
  decodeProtoConfigOptions,
  decodeProtoConversationCommands,
  decodeProtoConversationEntries,
} from "./proto-conversations-entries.ts";
import {
  ANSWER_FAILURES,
  CONFIG_FAILURES,
  END_REASONS,
  ERROR_CODES,
  IMAGE_FAILURES,
  NEEDS_TERMINAL_REASONS,
  SEND_FAILURES,
  STOP_FAILURES,
  UNAVAILABLE_REASONS,
} from "./proto-conversations-maps.ts";

function decodeBase64(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** Converts a Protobuf `ChannelResponse` into the canonical `ConversationsResponse` wire shape. */
export function decodeProtoConversationResponse(
  response: ProtoConversationsChannelResponse,
): ConversationsResponse | undefined {
  const id = response.id;
  switch (response.payload.case) {
    case "opened": {
      const ev = response.payload.value;
      return {
        id,
        op: "opened",
        conversationId: ev.conversationId,
        entries: decodeProtoConversationEntries(ev.entries),
        ...(ev.more && { more: true as const }),
        ...(ev.configFollows && { configFollows: true as const }),
        ...(ev.cursor && { cursor: { generation: ev.cursor.generation, seq: ev.cursor.seq } }),
        ...(ev.from && { from: { generation: ev.from.generation, seq: ev.from.seq } }),
      };
    }
    case "entries": {
      const ev = response.payload.value;
      return {
        id,
        op: "entries",
        entries: decodeProtoConversationEntries(ev.entries),
        ...(ev.cursor && { cursor: { generation: ev.cursor.generation, seq: ev.cursor.seq } }),
        ...(ev.from && { from: { generation: ev.from.generation, seq: ev.from.seq } }),
      };
    }
    case "display": {
      const ev = response.payload.value;
      if (!ev.value || !ev.cursor) return undefined;
      return {
        id,
        op: "display",
        value: {
          conversationId: ev.value.conversationId,
          count: ev.value.count,
          entries: ev.value.entries.map((entry) => ({
            id: entry.id,
            kind: entry.kind === DisplayMessageKind.ASSISTANT ? "assistant" : "user",
            text: entry.text,
            ...(entry.at !== undefined && { at: entry.at }),
          })),
        },
        cursor: { generation: ev.cursor.generation, seq: ev.cursor.seq },
        ...(ev.from && { from: { generation: ev.from.generation, seq: ev.from.seq } }),
      };
    }
    case "notStarted": {
      const config = decodeProtoConfigOptions(response.payload.value.config);
      return { id, op: "not_started", ...(config.length > 0 && { config }) };
    }
    case "unavailable":
      return {
        id,
        op: "unavailable",
        reason: UNAVAILABLE_REASONS[response.payload.value.reason] ?? "unsupported_agent",
      };
    case "error":
      return {
        id,
        op: "error",
        code: ERROR_CODES[response.payload.value.code] ?? "internal_error",
      };
    case "end":
      return {
        id: 0,
        op: "end",
        reason: END_REASONS[response.payload.value.reason] ?? "shutdown",
      };
    case "sent":
      return { id, op: "sent", seq: response.payload.value.seq };
    case "sendFailed":
      return {
        id,
        op: "send_failed",
        seq: response.payload.value.seq,
        reason: SEND_FAILURES[response.payload.value.reason] ?? "unknown",
        ...(response.payload.value.draft !== undefined && {
          draft: response.payload.value.draft,
        }),
      };
    case "stopped":
      return { id, op: "stopped", seq: response.payload.value.seq };
    case "stopFailed":
      return {
        id,
        op: "stop_failed",
        seq: response.payload.value.seq,
        reason: STOP_FAILURES[response.payload.value.reason] ?? "unknown",
      };
    case "imageSaved":
      return {
        id,
        op: "image_saved",
        seq: response.payload.value.seq,
        path: response.payload.value.path,
      };
    case "imageFailed":
      return {
        id,
        op: "image_failed",
        seq: response.payload.value.seq,
        reason: IMAGE_FAILURES[response.payload.value.reason] ?? "failed",
      };
    case "suggestion":
      return {
        id,
        op: "suggestion",
        seq: response.payload.value.seq,
        ...(response.payload.value.text !== undefined && { text: response.payload.value.text }),
      };
    case "older":
      return {
        id,
        op: "older",
        seq: response.payload.value.seq,
        entries: decodeProtoConversationEntries(response.payload.value.entries),
        ...(response.payload.value.more && { more: true as const }),
      };
    case "unsupported":
      return {
        id,
        op: "unsupported",
        ...(response.payload.value.hasSeq && { seq: response.payload.value.seq }),
      };
    case "commands":
      return {
        id,
        op: "commands",
        seq: response.payload.value.seq,
        commands: decodeProtoConversationCommands(response.payload.value.commands),
      };
    case "config":
      return {
        id,
        op: "config",
        options: decodeProtoConfigOptions(response.payload.value.options),
      };
    case "configSet":
      return { id, op: "config_set", seq: response.payload.value.seq };
    case "configFailed":
      return {
        id,
        op: "config_failed",
        seq: response.payload.value.seq,
        reason: CONFIG_FAILURES[response.payload.value.reason] ?? "unknown",
      };
    case "answered":
      return { id, op: "answered", seq: response.payload.value.seq };
    case "answerFailed":
      return {
        id,
        op: "answer_failed",
        seq: response.payload.value.seq,
        reason: ANSWER_FAILURES[response.payload.value.reason] ?? "unknown",
      };
    case "needsTerminal": {
      const ev = response.payload.value;
      const reason = ev.reason !== undefined ? NEEDS_TERMINAL_REASONS[ev.reason] : undefined;
      return {
        id,
        op: "needs_terminal",
        active: ev.active,
        ...(ev.active && { reason: reason ?? "unrecognized_prompt" }),
      };
    }
    default:
      return undefined;
  }
}

/** Converts a validated `ConversationsRequest` JSON object into a Protobuf `ChannelRequest`. */
export function encodeProtoConversationRequest(
  frame: unknown,
):
  | { readonly kind: "proto"; readonly message: ProtoConversationsChannelRequest }
  | { readonly kind: "unsupported"; readonly id: number; readonly seq?: number | undefined }
  | { readonly kind: "invalid" } {
  const parsed = conversationsRequestSchema.safeParse(frame);
  if (!parsed.success) return { kind: "invalid" };
  const req = parsed.data;
  switch (req.op) {
    case "open":
      return {
        kind: "proto",
        message: createProto(ChannelRequestSchema, {
          id: req.id,
          payload: {
            case: "open",
            value: createProto(OpenConversationSchema, {
              reference: createProto(ConversationTerminalRefSchema, {
                environmentId: req.reference.environmentId,
                coreId: req.reference.coreId,
                address: req.reference.address,
              }),
              ...(req.resume && {
                resume: createProto(ConversationResumeSchema, {
                  ...(req.resume.cursor && {
                    cursor: createProto(TopicCursorSchema, {
                      generation: req.resume.cursor.generation,
                      seq: req.resume.cursor.seq,
                    }),
                  }),
                  ...(req.resume.display && {
                    display: createProto(DisplayResumeSchema, {
                      mode:
                        req.resume.display.mode === "text"
                          ? DisplayMode.TEXT
                          : DisplayMode.METADATA,
                      ...(req.resume.display.cursor && {
                        cursor: createProto(TopicCursorSchema, {
                          generation: req.resume.display.cursor.generation,
                          seq: req.resume.display.cursor.seq,
                        }),
                      }),
                    }),
                  }),
                }),
              }),
            }),
          },
        }),
      };
    case "close":
      return {
        kind: "proto",
        message: createProto(ChannelRequestSchema, {
          id: req.id,
          payload: { case: "close", value: createProto(CloseConversationSchema, {}) },
        }),
      };
    case "send":
      return {
        kind: "proto",
        message: createProto(ChannelRequestSchema, {
          id: req.id,
          payload: {
            case: "send",
            value: createProto(SendMessageSchema, {
              seq: req.seq,
              text: req.text,
              replaceDraft: req.replaceDraft === true,
            }),
          },
        }),
      };
    case "image":
      return {
        kind: "proto",
        message: createProto(ChannelRequestSchema, {
          id: req.id,
          payload: {
            case: "image",
            value: createProto(ImageSliceSchema, {
              seq: req.seq,
              mediaType: req.type,
              total: req.total,
              offset: req.offset,
              data: decodeBase64(req.data),
              last: req.last === true,
            }),
          },
        }),
      };
    case "image_cancel":
      return {
        kind: "proto",
        message: createProto(ChannelRequestSchema, {
          id: req.id,
          payload: { case: "imageCancel", value: createProto(ImageCancelSchema, { seq: req.seq }) },
        }),
      };
    case "suggestion":
      return {
        kind: "proto",
        message: createProto(ChannelRequestSchema, {
          id: req.id,
          payload: {
            case: "suggestion",
            value: createProto(ReadSuggestionSchema, { seq: req.seq }),
          },
        }),
      };
    case "older":
      return {
        kind: "proto",
        message: createProto(ChannelRequestSchema, {
          id: req.id,
          payload: { case: "older", value: createProto(LoadOlderSchema, { seq: req.seq }) },
        }),
      };
    case "stop":
      return {
        kind: "proto",
        message: createProto(ChannelRequestSchema, {
          id: req.id,
          payload: { case: "stop", value: createProto(StopTurnSchema, { seq: req.seq }) },
        }),
      };
    case "commands":
      return {
        kind: "proto",
        message: createProto(ChannelRequestSchema, {
          id: req.id,
          payload: { case: "commands", value: createProto(ListCommandsSchema, { seq: req.seq }) },
        }),
      };
    case "set_config":
      return {
        kind: "proto",
        message: createProto(ChannelRequestSchema, {
          id: req.id,
          payload: {
            case: "setConfig",
            value: createProto(SetConfigSchema, {
              seq: req.seq,
              configId: req.configId,
              value: req.value,
            }),
          },
        }),
      };
    case "answer":
      return {
        kind: "proto",
        message: createProto(ChannelRequestSchema, {
          id: req.id,
          payload: {
            case: "answer",
            value: createProto(AnswerQuestionSchema, {
              seq: req.seq,
              entry: req.entry,
              keys: [...req.keys],
            }),
          },
        }),
      };
  }
}
