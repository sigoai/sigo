import { EnvironmentRequestUnsent } from "@sigo/daemon-protocol";
import { ProtoInboxUnauthorizedError } from "@sigo/terminals/client";
import type { InboxPreview, InboxReplyResult, InboxRequest } from "@sigo/terminals/contract";
import { describe, expect, it } from "vitest";

import type { previewInboxRequest, replyInboxRequest } from "../environment-api.ts";
import { EnvironmentError } from "../environment/connection.ts";
import { AccessRefused } from "../environment/join.ts";
import { fakeEnvironmentConnection } from "../test/environment-connection.ts";
import { replyNoticeAction, screenQuestion, sendCardReply } from "./card-reply.ts";

const REQUEST: InboxRequest = {
  reference: { environmentId: "env", coreId: "core", terminalId: "t1" },
  createdAt: 1,
  turn: 1,
  blockedAt: 2,
};

const ENVIRONMENT = fakeEnvironmentConnection();

const CURRENT: InboxPreview = {
  status: "current",
  tail: ["要继续吗？"],
  agent: null,
};

const STALE: InboxPreview = { status: "superseded", agent: null, handler: null };

function previewOf(value: InboxPreview) {
  return (async () => value) as typeof previewInboxRequest;
}

function sendOf(value: InboxReplyResult, calls: unknown[] = []) {
  return (async (_environment, _request, input) => {
    calls.push(input);
    return value;
  }) as typeof replyInboxRequest;
}

const signal = () => new AbortController().signal;

describe("卡内回复先核对再发送", () => {
  it("请求仍有效才发按键，键原样送出", async () => {
    const calls: unknown[] = [];
    const outcome = await sendCardReply({
      environment: ENVIRONMENT,
      request: REQUEST,
      key: "2",
      signal: signal(),
      preview: previewOf(CURRENT),
      send: sendOf({ status: "sent", agent: null }, calls),
    });
    expect(outcome).toEqual({ kind: "sent" });
    expect(calls).toEqual([{ kind: "key", key: "2" }]);
  });

  it("names the question that the card showed", async () => {
    const question = screenQuestion({ question: "Run ls?", options: [{ key: "1", text: "Yes" }] });
    const named: unknown[] = [];
    const send: typeof replyInboxRequest = async (...args) => {
      named.push(args[5]);
      return { status: "sent", agent: null };
    };
    const reply = { environment: ENVIRONMENT, request: REQUEST, key: "1" as const, send };
    const preview = previewOf(CURRENT);
    await sendCardReply({ ...reply, question, signal: signal(), preview });
    await sendCardReply({ ...reply, signal: signal(), preview });
    expect(named).toEqual(['[null,"Run ls?",[{"key":"1","text":"Yes"}],null]', undefined]);
  });

  it("请求已过期：不进入发送，什么都没送出去", async () => {
    const calls: unknown[] = [];
    const outcome = await sendCardReply({
      environment: ENVIRONMENT,
      request: REQUEST,
      key: "1",
      signal: signal(),
      preview: previewOf(STALE),
      send: sendOf({ status: "sent", agent: null }, calls),
    });
    expect(outcome).toEqual({ kind: "stale", stale: STALE });
    expect(calls).toEqual([]);
  });

  it("发送时请求已过期：报 stale 而不是 sent", async () => {
    const calls: unknown[] = [];
    const handled: InboxReplyResult = { status: "handled", agent: null, handler: null };
    const outcome = await sendCardReply({
      environment: ENVIRONMENT,
      request: REQUEST,
      key: "2",
      signal: signal(),
      preview: previewOf(CURRENT),
      send: sendOf(handled, calls),
    });
    expect(outcome).toEqual({ kind: "stale", stale: handled });
    expect(calls).toEqual([{ kind: "key", key: "2" }]);
  });

  it("核对成功后信号已中止：不发送任何字节", async () => {
    const calls: unknown[] = [];
    const controller = new AbortController();
    const outcome = await sendCardReply({
      environment: ENVIRONMENT,
      request: REQUEST,
      key: "enter",
      signal: controller.signal,
      preview: async () => {
        controller.abort();
        return CURRENT;
      },
      send: sendOf({ status: "sent", agent: null }, calls),
    });
    expect(outcome).toEqual({ kind: "failed" });
    expect(calls).toEqual([]);
  });

  it("核对期间连接断开：恢复后也没有补发按键", async () => {
    const calls: unknown[] = [];
    let connected = true;
    const outcome = await sendCardReply({
      environment: ENVIRONMENT,
      request: REQUEST,
      key: "enter",
      signal: signal(),
      canSend: () => connected,
      preview: async () => {
        connected = false;
        return CURRENT;
      },
      send: sendOf({ status: "sent", agent: null }, calls),
    });
    connected = true;
    expect(outcome).toEqual({ kind: "failed" });
    expect(calls).toEqual([]);
  });

  it("核对失败：报 failed，不进入发送", async () => {
    const calls: unknown[] = [];
    const outcome = await sendCardReply({
      environment: ENVIRONMENT,
      request: REQUEST,
      key: "1",
      signal: signal(),
      preview: async () => {
        throw new Error("offline");
      },
      send: sendOf({ status: "sent", agent: null }, calls),
    });
    expect(outcome).toEqual({ kind: "failed" });
    expect(calls).toEqual([]);
  });

  it("发送结果未知：报 unconfirmed，交给用户核对而不是自动重发", async () => {
    const outcome = await sendCardReply({
      environment: ENVIRONMENT,
      request: REQUEST,
      key: "enter",
      signal: signal(),
      preview: previewOf(CURRENT),
      send: async () => {
        throw new Error("timeout");
      },
    });
    expect(outcome).toEqual({ kind: "unconfirmed" });
  });

  it("reports a reply that never left this phone as failed, not as unconfirmed", async () => {
    const outcome = await sendCardReply({
      environment: ENVIRONMENT,
      request: REQUEST,
      key: "1",
      signal: signal(),
      preview: previewOf(CURRENT),
      send: async () => {
        throw new EnvironmentRequestUnsent(new Error("offline"));
      },
    });
    expect(outcome).toEqual({ kind: "failed" });
  });

  it.each([
    ["AccessRefused", (): Error => new AccessRefused("device_revoked")],
    ["unauthorized", (): Error => new ProtoInboxUnauthorizedError()],
    ["403", (): Error => new EnvironmentError(403)],
  ])("发送阶段 %s：报 refused（确定没发送），不说结果未知", async (_label, failure) => {
    const calls: unknown[] = [];
    const outcome = await sendCardReply({
      environment: ENVIRONMENT,
      request: REQUEST,
      key: "enter",
      signal: signal(),
      preview: previewOf(CURRENT),
      send: async () => {
        calls.push("sent");
        throw failure();
      },
    });
    expect(outcome).toEqual({ kind: "refused" });
    expect(calls).toEqual(["sent"]);
  });

  it.each([
    ["AccessRefused", (): Error => new AccessRefused("not_in_account")],
    ["unauthorized", (): Error => new ProtoInboxUnauthorizedError()],
  ])("核对阶段 %s：报 refused，不降级成网络失败", async (_label, failure) => {
    const calls: unknown[] = [];
    const outcome = await sendCardReply({
      environment: ENVIRONMENT,
      request: REQUEST,
      key: "1",
      signal: signal(),
      preview: async () => {
        throw failure();
      },
      send: sendOf({ status: "sent", agent: null }, calls),
    });
    expect(outcome).toEqual({ kind: "refused" });
    expect(calls).toEqual([]);
  });

  it("reports forbidden on 403 control_denied without warning about unknown delivery", async () => {
    const outcome = await sendCardReply({
      environment: ENVIRONMENT,
      request: REQUEST,
      key: "1",
      signal: signal(),
      preview: previewOf(CURRENT),
      send: async () => {
        throw new EnvironmentError(403, "control_denied");
      },
    });
    expect(outcome).toEqual({ kind: "forbidden" });
  });

  it("核对进行中不给提示条动作，结束后恢复", () => {
    const onPress = () => undefined;
    const action = { label: "打开终端", onPress };
    expect(replyNoticeAction(true, action)).toBeUndefined();
    expect(replyNoticeAction(false, action)).toBe(action);
  });
});
