import {
  ChannelEndReason,
  ChannelErrorCode,
  ChannelRequestSchema,
  CloseConversationSchema,
  ConversationResumeSchema,
  ConversationTerminalRefSchema,
  createProto,
  DisplayMessageKind,
  DisplayMode,
  DisplayResumeSchema,
  ImageCancelSchema,
  ImageFailureReason,
  ImageSliceSchema,
  LoadOlderSchema,
  OpenConversationSchema,
  ReadSuggestionSchema,
  SendFailureReason,
  SendMessageSchema,
  StopFailureReason,
  StopTurnSchema,
  TopicCursorSchema,
  UnavailableReason,
  type ProtoConversationsChannelRequest,
  type ProtoConversationsChannelResponse,
} from "@sigo/daemon-protocol";

import {
  conversationsRequestSchema,
  type ConversationImageFailure,
  type ConversationSendFailure,
  type ConversationStopFailure,
  type ConversationsEndReason,
  type ConversationsErrorCode,
  type ConversationsResponse,
  type ConversationUnavailableReason,
} from "../contract.ts";
import { decodeProtoConversationEntries } from "./proto-conversations-entries.ts";

function decodeBase64(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

const UNAVAILABLE_REASONS: Readonly<Record<number, ConversationUnavailableReason>> = {
  [UnavailableReason.NOT_AGENT_TERMINAL]: "not_agent_terminal",
  [UnavailableReason.UNSUPPORTED_AGENT]: "unsupported_agent",
  [UnavailableReason.NO_FOREGROUND_PROCESS]: "no_foreground_process",
  [UnavailableReason.NO_SESSION_FOR_PID]: "no_session_for_pid",
  [UnavailableReason.INVALID_SESSION_FILE]: "invalid_session_file",
  [UnavailableReason.TRANSCRIPT_NOT_FOUND]: "transcript_not_found",
  [UnavailableReason.REMOTE_MACHINE]: "remote_machine",
  [UnavailableReason.UNSUPPORTED_AGENT_VERSION]: "unsupported_agent_version",
  [UnavailableReason.UNREADABLE_TRANSCRIPT]: "unreadable_transcript",
  [UnavailableReason.NOT_LAUNCHED_BY_SIGO]: "not_launched_by_sigo",
  [UnavailableReason.AGENT_SIGNED_OUT]: "agent_signed_out",
};

const ERROR_CODES: Readonly<Record<number, ConversationsErrorCode>> = {
  [ChannelErrorCode.INVALID_REQUEST]: "invalid_request",
  [ChannelErrorCode.TERMINAL_NOT_FOUND]: "terminal_not_found",
  [ChannelErrorCode.LIMIT_EXCEEDED]: "limit_exceeded",
  [ChannelErrorCode.INTERNAL_ERROR]: "internal_error",
};

const END_REASONS: Readonly<Record<number, ConversationsEndReason>> = {
  [ChannelEndReason.PROTOCOL_ERROR]: "protocol_error",
  [ChannelEndReason.ACCESS_REVOKED]: "access_revoked",
  [ChannelEndReason.SESSION_ENDED]: "session_ended",
  [ChannelEndReason.CORE_CHANGED]: "core_changed",
  [ChannelEndReason.SHUTDOWN]: "shutdown",
};

const SEND_FAILURES: Readonly<Record<number, ConversationSendFailure>> = {
  [SendFailureReason.BLOCKED]: "blocked",
  [SendFailureReason.FORBIDDEN]: "forbidden",
  [SendFailureReason.UNAVAILABLE]: "unavailable",
  [SendFailureReason.NOT_OPEN]: "not_open",
  [SendFailureReason.UNKNOWN]: "unknown",
};

const STOP_FAILURES: Readonly<Record<number, ConversationStopFailure>> = {
  [StopFailureReason.NOT_STOPPED]: "not_stopped",
  [StopFailureReason.FORBIDDEN]: "forbidden",
  [StopFailureReason.UNAVAILABLE]: "unavailable",
  [StopFailureReason.NOT_OPEN]: "not_open",
  [StopFailureReason.UNKNOWN]: "unknown",
};

const IMAGE_FAILURES: Readonly<Record<number, ConversationImageFailure>> = {
  [ImageFailureReason.FORBIDDEN]: "forbidden",
  [ImageFailureReason.INVALID]: "invalid",
  [ImageFailureReason.UNAVAILABLE]: "unavailable",
  [ImageFailureReason.NOT_OPEN]: "not_open",
  [ImageFailureReason.FAILED]: "failed",
};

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
        ...(ev.refusesImages && { images: false as const }),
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
    case "notStarted":
      return { id, op: "not_started" };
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
            value: createProto(SendMessageSchema, { seq: req.seq, text: req.text }),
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
    case "set_config":
      return { kind: "unsupported", id: req.id, seq: req.seq };
  }
}
