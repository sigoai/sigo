import {
  AnswerQuestionSchema,
  ChannelRequestSchema,
  CloseConversationSchema,
  createProto,
  DisplayMessageKind,
  DisplayMode,
  ImageCancelSchema,
  ImageSliceSchema,
  ListCommandsSchema,
  LoadOlderSchema,
  OpenConversationSchema,
  ReadSuggestionSchema,
  SendMessageSchema,
  SetConfigSchema,
  StopTurnSchema,
  type ChannelRequest as ProtoConversationsChannelRequest,
  type ChannelResponse as ProtoConversationsChannelResponse,
} from "@sigo/daemon-protocol";

import type { ConversationsResponse } from "../contract.ts";
import type { ConversationsChannelRequest } from "./conversations-client-types.ts";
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

type Payload = ProtoConversationsChannelRequest["payload"];

function encodePayload(request: ConversationsChannelRequest): Payload {
  switch (request.op) {
    case "open": {
      const { reference, resume } = request;
      const display = resume?.display;
      return {
        case: "open",
        value: createProto(OpenConversationSchema, {
          reference,
          ...(resume && {
            resume: {
              ...(resume.cursor && { cursor: resume.cursor }),
              ...(display && {
                display: {
                  mode: display.mode === "text" ? DisplayMode.TEXT : DisplayMode.METADATA,
                  ...(display.cursor && { cursor: display.cursor }),
                },
              }),
            },
          }),
        }),
      };
    }
    case "close":
      return { case: "close", value: createProto(CloseConversationSchema, {}) };
    case "send":
      return {
        case: "send",
        value: createProto(SendMessageSchema, {
          seq: request.seq,
          text: request.text,
          replaceDraft: request.replaceDraft === true,
        }),
      };
    case "image":
      return {
        case: "image",
        value: createProto(ImageSliceSchema, {
          seq: request.seq,
          mediaType: request.type,
          total: request.total,
          offset: request.offset,
          data: request.data,
          last: request.last === true,
        }),
      };
    case "image_cancel":
      return { case: "imageCancel", value: createProto(ImageCancelSchema, { seq: request.seq }) };
    case "suggestion":
      return { case: "suggestion", value: createProto(ReadSuggestionSchema, { seq: request.seq }) };
    case "older":
      return { case: "older", value: createProto(LoadOlderSchema, { seq: request.seq }) };
    case "stop":
      return { case: "stop", value: createProto(StopTurnSchema, { seq: request.seq }) };
    case "commands":
      return { case: "commands", value: createProto(ListCommandsSchema, { seq: request.seq }) };
    case "set_config":
      return {
        case: "setConfig",
        value: createProto(SetConfigSchema, {
          seq: request.seq,
          configId: request.configId,
          value: request.value,
        }),
      };
    case "answer":
      return {
        case: "answer",
        value: createProto(AnswerQuestionSchema, {
          seq: request.seq,
          entry: request.entry,
          keys: request.keys,
        }),
      };
  }
}

/** Converts one request of the Chat client into its `ChannelRequest` message. */
export function encodeProtoConversationRequest(
  request: ConversationsChannelRequest,
): ProtoConversationsChannelRequest {
  return createProto(ChannelRequestSchema, { id: request.id, payload: encodePayload(request) });
}
