import {
  ChannelEndReason,
  ChannelResponseSchema,
  ConfigFailureReason,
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

    const commands = encodeProtoConversationRequest({ id: 1, op: "commands", seq: 8 });
    expect(commands).toMatchObject({
      kind: "proto",
      message: { id: 1, payload: { case: "commands", value: { seq: 8 } } },
    });

    const setConfig = encodeProtoConversationRequest({
      id: 1,
      op: "set_config",
      seq: 9,
      configId: "mode",
      value: "plan",
    });
    expect(setConfig).toMatchObject({
      kind: "proto",
      message: {
        id: 1,
        payload: {
          case: "setConfig",
          value: { seq: 9, configId: "mode", value: "plan" },
        },
      },
    });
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

  it("decodes commands, config, config_set, config_failed, configFollows, and not_started config", () => {
    const commands = decodeProtoConversationResponse(
      createProto(ChannelResponseSchema, {
        id: 1,
        payload: {
          case: "commands",
          value: {
            seq: 8,
            commands: [
              { name: "compact", description: "Compact", terminal: false },
              { name: "review", description: "Review", terminal: false, hint: "what to review" },
              { name: "model", description: "Model", terminal: true },
            ],
          },
        },
      }),
    );
    expect(conversationsResponseSchema.safeParse(commands).success).toBe(true);
    expect(commands).toEqual({
      id: 1,
      op: "commands",
      seq: 8,
      commands: [
        { name: "compact", description: "Compact" },
        { name: "review", description: "Review", hint: "what to review" },
        { name: "model", description: "Model", terminal: true },
      ],
    });

    const config = decodeProtoConversationResponse(
      createProto(ChannelResponseSchema, {
        id: 1,
        payload: {
          case: "config",
          value: {
            options: [
              {
                id: "mode",
                name: "Mode",
                category: "mode",
                value: "plan",
                choices: [
                  { value: "default", name: "Default", danger: false },
                  { value: "plan", name: "Plan", description: "Plan first", danger: false },
                ],
              },
            ],
          },
        },
      }),
    );
    expect(conversationsResponseSchema.safeParse(config).success).toBe(true);
    expect(config).toEqual({
      id: 1,
      op: "config",
      options: [
        {
          id: "mode",
          name: "Mode",
          category: "mode",
          value: "plan",
          choices: [
            { value: "default", name: "Default" },
            { value: "plan", name: "Plan", description: "Plan first" },
          ],
        },
      ],
    });

    const setOk = decodeProtoConversationResponse(
      createProto(ChannelResponseSchema, {
        id: 1,
        payload: { case: "configSet", value: { seq: 9 } },
      }),
    );
    expect(setOk).toEqual({ id: 1, op: "config_set", seq: 9 });

    const setFail = decodeProtoConversationResponse(
      createProto(ChannelResponseSchema, {
        id: 1,
        payload: {
          case: "configFailed",
          value: { seq: 10, reason: ConfigFailureReason.FORBIDDEN },
        },
      }),
    );
    expect(setFail).toEqual({ id: 1, op: "config_failed", seq: 10, reason: "forbidden" });

    const openedFollows = decodeProtoConversationResponse(
      createProto(ChannelResponseSchema, {
        id: 1,
        payload: {
          case: "opened",
          value: {
            conversationId: "c1",
            entries: [],
            more: false,
            refusesImages: true,
            configFollows: true,
          },
        },
      }),
    );
    expect(openedFollows).toEqual({
      id: 1,
      op: "opened",
      conversationId: "c1",
      entries: [],
      images: false,
      configFollows: true,
    });
  });
});
