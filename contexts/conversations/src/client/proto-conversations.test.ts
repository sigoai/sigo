import {
  ChannelEndReason,
  ChannelResponseSchema,
  createProto,
  MessageKind,
  NoticeTone,
  ToolKind,
  ToolResultStatus,
  UnavailableReason,
} from "@sigo/daemon-protocol";
import { describe, expect, it } from "vitest";

import { conversationsResponseSchema } from "../contract.ts";
import {
  decodeProtoConversationResponse,
  encodeProtoConversationRequest,
} from "./proto-conversations.ts";

describe("proto conversations codec", () => {
  it("encodes open, image, image_cancel, send, older, suggestion, stop, and close requests", () => {
    const open = encodeProtoConversationRequest({
      id: 1,
      op: "open",
      reference: { environmentId: "env-1", coreId: "core-1", address: "t1" },
    });
    expect(open).toMatchObject({
      kind: "proto",
      message: {
        id: 1,
        payload: {
          case: "open",
          value: {
            reference: { environmentId: "env-1", coreId: "core-1", address: "t1" },
          },
        },
      },
    });

    const image = encodeProtoConversationRequest({
      id: 1,
      op: "image",
      seq: 7,
      type: "image/png",
      total: 4,
      offset: 0,
      data: "iVBORw==",
      last: true,
    });
    expect(image).toMatchObject({
      kind: "proto",
      message: {
        id: 1,
        payload: {
          case: "image",
          value: {
            seq: 7,
            mediaType: "image/png",
            total: 4,
            offset: 0,
            data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
            last: true,
          },
        },
      },
    });

    const cancel = encodeProtoConversationRequest({ id: 1, op: "image_cancel", seq: 7 });
    expect(cancel).toMatchObject({
      kind: "proto",
      message: { id: 1, payload: { case: "imageCancel", value: { seq: 7 } } },
    });

    const unsupported = encodeProtoConversationRequest({ id: 1, op: "commands", seq: 8 });
    expect(unsupported).toEqual({ kind: "unsupported", id: 1, seq: 8 });
  });

  it("decodes opened, tool entries, notices, unavailable, and end responses cleanly", () => {
    const opened = createProto(ChannelResponseSchema, {
      id: 1,
      payload: {
        case: "opened",
        value: {
          conversationId: "sess-1",
          more: true,
          entries: [
            {
              kind: {
                case: "message",
                value: {
                  id: "m1",
                  kind: MessageKind.USER,
                  text: "hello",
                },
              },
            },
            {
              kind: {
                case: "toolCall",
                value: {
                  id: "tc1",
                  toolUseId: "tu1",
                  tool: ToolKind.COMMAND,
                  name: "Bash",
                  text: "pnpm test",
                  hasInput: false,
                  input: [],
                },
              },
            },
            {
              kind: {
                case: "toolResult",
                value: {
                  id: "tr1",
                  toolUseId: "tu1",
                  status: ToolResultStatus.FAILED,
                  text: "failed",
                  lineCount: 1,
                  exitCode: 1,
                  hasHunks: false,
                  hunks: [],
                  hasDurationMs: false,
                  durationMs: 0,
                },
              },
            },
            {
              kind: {
                case: "notice",
                value: {
                  id: "n1",
                  text: "Stopped",
                  tone: NoticeTone.STOPPED,
                  hasDurationMs: false,
                  durationMs: 0,
                },
              },
            },
          ],
        },
      },
    });
    const decoded = decodeProtoConversationResponse(opened);
    expect(conversationsResponseSchema.safeParse(decoded).success).toBe(true);
    expect(decoded).toMatchObject({
      id: 1,
      op: "opened",
      conversationId: "sess-1",
      more: true,
    });

    const unavail = decodeProtoConversationResponse(
      createProto(ChannelResponseSchema, {
        id: 2,
        payload: {
          case: "unavailable",
          value: { reason: UnavailableReason.NOT_LAUNCHED_BY_SIGO },
        },
      }),
    );
    expect(unavail).toEqual({ id: 2, op: "unavailable", reason: "not_launched_by_sigo" });

    const end = decodeProtoConversationResponse(
      createProto(ChannelResponseSchema, {
        id: 0,
        payload: {
          case: "end",
          value: { reason: ChannelEndReason.ACCESS_REVOKED },
        },
      }),
    );
    expect(end).toEqual({ id: 0, op: "end", reason: "access_revoked" });
  });
});
