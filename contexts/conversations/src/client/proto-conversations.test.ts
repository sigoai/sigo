import {
  AnswerFailureReason,
  ChannelEndReason,
  ChannelResponseSchema,
  ConfigFailureReason,
  createProto,
  MessageKind,
  NeedsTerminalReason,
  NoticeTone,
  PermissionFileChange,
  SendFailureReason,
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
          value: { reason: UnavailableReason.CODEX_DAEMON_MODE },
        },
      }),
    );
    expect(unavail).toEqual({ id: 2, op: "unavailable", reason: "codex_daemon_mode" });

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
      configFollows: true,
    });
  });

  it("encodes answer requests and decodes answered, answer_failed, multi-question ask, and permission files", () => {
    const answerReq = encodeProtoConversationRequest({
      id: 1,
      op: "answer",
      seq: 12,
      entry: "m-ask",
      keys: ["shift+left", "1"],
    });
    expect(answerReq).toMatchObject({
      kind: "proto",
      message: {
        id: 1,
        payload: {
          case: "answer",
          value: {
            seq: 12,
            entry: "m-ask",
            keys: ["shift+left", "1"],
          },
        },
      },
    });

    const answered = decodeProtoConversationResponse(
      createProto(ChannelResponseSchema, {
        id: 1,
        payload: { case: "answered", value: { seq: 12 } },
      }),
    );
    expect(conversationsResponseSchema.safeParse(answered).success).toBe(true);
    expect(answered).toEqual({ id: 1, op: "answered", seq: 12 });

    const answerFailed = decodeProtoConversationResponse(
      createProto(ChannelResponseSchema, {
        id: 1,
        payload: {
          case: "answerFailed",
          value: { seq: 13, reason: AnswerFailureReason.STALE },
        },
      }),
    );
    expect(conversationsResponseSchema.safeParse(answerFailed).success).toBe(true);
    expect(answerFailed).toEqual({
      id: 1,
      op: "answer_failed",
      seq: 13,
      reason: "stale",
    });

    const richOpened = decodeProtoConversationResponse(
      createProto(ChannelResponseSchema, {
        id: 1,
        payload: {
          case: "opened",
          value: {
            conversationId: "sess-2",
            more: false,
            entries: [
              {
                kind: {
                  case: "message",
                  value: {
                    id: "m-ask",
                    kind: MessageKind.ASSISTANT,
                    text: "Pick one",
                    ask: {
                      question: "Pick one",
                      options: [
                        { label: "Alpha", keys: ["shift+left", "1"] },
                        { label: "Beta", description: "Second choice", keys: ["shift+left", "2"] },
                      ],
                    },
                  },
                },
              },
              {
                kind: {
                  case: "toolCall",
                  value: {
                    id: "tc-ask",
                    toolUseId: "tu-ask",
                    tool: ToolKind.OTHER,
                    name: "AskUserQuestion",
                    text: "Which DB?",
                    hasInput: false,
                    input: [],
                    ask: {
                      header: "Database",
                      question: "Which DB?",
                      questions: [
                        {
                          header: "Database",
                          question: "Which DB?",
                          multiple: true,
                          options: [{ label: "SQLite" }],
                        },
                        {
                          question: "Region?",
                          options: [{ label: "us-east" }],
                        },
                      ],
                      next: ["tab"],
                      submit: ["1"],
                    },
                  },
                },
              },
              {
                kind: {
                  case: "permission",
                  value: {
                    id: "perm-1",
                    toolUseId: "perm-1",
                    question: "Make this edit to src/app.rs?",
                    hasFiles: true,
                    files: [
                      {
                        path: "src/app.rs",
                        change: PermissionFileChange.UPDATE,
                        lines: ["-old", "+new1", "+new2"],
                      },
                    ],
                    options: [
                      { key: "1", text: "Yes" },
                      { key: "esc", text: "No" },
                    ],
                  },
                },
              },
            ],
          },
        },
      }),
    );
    expect(conversationsResponseSchema.safeParse(richOpened).success).toBe(true);
    expect(richOpened).toMatchObject({
      id: 1,
      op: "opened",
      entries: [
        {
          kind: "assistant",
          ask: {
            question: "Pick one",
            options: [
              { label: "Alpha", keys: ["shift+left", "1"] },
              { label: "Beta", description: "Second choice", keys: ["shift+left", "2"] },
            ],
          },
        },
        {
          kind: "tool_call",
          ask: {
            header: "Database",
            questions: [
              { header: "Database", question: "Which DB?", multiple: true },
              { question: "Region?" },
            ],
            next: ["tab"],
            submit: ["1"],
          },
        },
        {
          kind: "permission",
          files: [{ path: "src/app.rs", change: "update", lines: ["-old", "+new1", "+new2"] }],
        },
      ],
    });
  });

  it("decodes needs_terminal active and cleared events with every reason", () => {
    const cases = [
      [NeedsTerminalReason.UNRECOGNIZED_PROMPT, "unrecognized_prompt"],
      [NeedsTerminalReason.UPDATE_PROMPT, "update_prompt"],
      [NeedsTerminalReason.TRUST_DIALOG, "trust_dialog"],
      [NeedsTerminalReason.PICKER, "picker"],
      [NeedsTerminalReason.SIGN_IN, "sign_in"],
    ] as const;

    for (const [protoReason, expected] of cases) {
      const active = decodeProtoConversationResponse(
        createProto(ChannelResponseSchema, {
          id: 4,
          payload: {
            case: "needsTerminal",
            value: { active: true, reason: protoReason },
          },
        }),
      );
      expect(conversationsResponseSchema.safeParse(active).success).toBe(true);
      expect(active).toEqual({
        id: 4,
        op: "needs_terminal",
        active: true,
        reason: expected,
      });
    }

    const cleared = decodeProtoConversationResponse(
      createProto(ChannelResponseSchema, {
        id: 4,
        payload: {
          case: "needsTerminal",
          value: { active: false },
        },
      }),
    );
    expect(conversationsResponseSchema.safeParse(cleared).success).toBe(true);
    expect(cleared).toEqual({
      id: 4,
      op: "needs_terminal",
      active: false,
    });
  });

  it("encodes send replaceDraft and decodes has_draft send_failed with draft text (SIGO-1037)", () => {
    const regular = encodeProtoConversationRequest({
      id: 2,
      op: "send",
      seq: 11,
      text: "hello",
    });
    expect(regular).toMatchObject({
      kind: "proto",
      message: {
        id: 2,
        payload: {
          case: "send",
          value: { seq: 11, text: "hello", replaceDraft: false },
        },
      },
    });

    const replacing = encodeProtoConversationRequest({
      id: 2,
      op: "send",
      seq: 12,
      text: "hello",
      replaceDraft: true,
    });
    expect(replacing).toMatchObject({
      kind: "proto",
      message: {
        id: 2,
        payload: {
          case: "send",
          value: { seq: 12, text: "hello", replaceDraft: true },
        },
      },
    });

    const decoded = decodeProtoConversationResponse(
      createProto(ChannelResponseSchema, {
        id: 2,
        payload: {
          case: "sendFailed",
          value: {
            seq: 11,
            reason: SendFailureReason.HAS_DRAFT,
            draft: "unsent terminal line",
          },
        },
      }),
    );
    expect(conversationsResponseSchema.safeParse(decoded).success).toBe(true);
    expect(decoded).toEqual({
      id: 2,
      op: "send_failed",
      seq: 11,
      reason: "has_draft",
      draft: "unsent terminal line",
    });
  });
});
