import type {
  InboxEntry,
  InboxPreview,
  InboxReplyResult,
  InboxRequest,
} from "@sigo/terminals/contract";
import { act, useEffect } from "react";
import { createRoot } from "test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { replyInboxRequest } from "../environment-api.ts";
import type { EnvironmentConnection } from "../environment/connection.ts";
import { AccessRefused } from "../environment/join.ts";
import { useCardReply, type CardReply, type CardReplyOptions } from "./use-card-reply.ts";

vi.mock("../environment-api.ts", () => ({
  previewInboxRequest: vi.fn(),
  replyInboxRequest: vi.fn(),
}));
vi.mock("../environment/relay.ts", () => ({ relayConnectionFor: vi.fn() }));

const SERVICE = new URL("http://127.0.0.1:8791");
const REQUEST: InboxRequest = {
  reference: { environmentId: "env", coreId: "core", address: "t1" },
  createdAt: 1,
  turn: 1,
  blockedAt: 2,
};
const ENTRY: InboxEntry = {
  reference: REQUEST.reference,
  createdAt: 1,
  group: "attention",
  state: "blocked",
  title: "SIGO-204 收尾",
  agent: "claude",
  kind: "question",
  message: "要继续吗？",
  progress: null,
  since: 2,
  turn: 1,
  parent: null,
  cwd: "/tmp/sigo-204/card",
  request: REQUEST,
  mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
};
const ENVIRONMENT: EnvironmentConnection = {
  id: "env",
  post: () => Promise.reject(new Error("卡内回复测试不直接发请求")),
  lease: () => ({ session: null, post: ENVIRONMENT.post }),
  device: async () => undefined,
  join: async () => {},
};
const CURRENT: InboxPreview = { status: "current", tail: ["要继续吗？"], agent: null };
const SENT: InboxReplyResult = { status: "sent", agent: null };

let latest: CardReply | undefined;

function capture(reply: CardReply) {
  latest = reply;
}

function Probe({ entry, options }: { entry: InboxEntry; options: CardReplyOptions }) {
  const reply = useCardReply(SERVICE, entry, options);
  useEffect(() => capture(reply), [reply]);
  return null;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function flush(times = 4) {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
}

function render(entry: InboxEntry, options: CardReplyOptions, key = "entry") {
  const renderer = createRoot();
  act(() => renderer.render(<Probe key={key} entry={entry} options={options} />));
  return renderer;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("useCardReply", () => {
  it("sent 后保持禁用与「已发送」，换 entryKey 重挂才解锁", async () => {
    let sendCalls = 0;
    const options: CardReplyOptions = {
      connection: ENVIRONMENT,
      preview: async () => CURRENT,
      send: async () => {
        sendCalls += 1;
        return SENT;
      },
    };
    const renderer = render(ENTRY, options);
    await act(async () => {
      latest?.reply("1");
      await flush();
    });
    expect(latest?.state).toEqual({ kind: "sent" });
    expect(latest?.sending).toBe("1");
    act(() => latest?.reply("2"));
    expect(sendCalls).toBe(1);

    act(() =>
      renderer.render(
        <Probe
          key="next-request"
          entry={{ ...ENTRY, turn: 2, request: { ...REQUEST, turn: 2, blockedAt: 3 } }}
          options={options}
        />,
      ),
    );
    expect(latest?.state).toEqual({ kind: "idle" });
    expect(latest?.sending).toBeUndefined();
    act(() => renderer.unmount());
  });

  it("inFlight 连点只核对并发送一次", async () => {
    const checked = deferred<InboxPreview>();
    let previewCalls = 0;
    let sendCalls = 0;
    const options: CardReplyOptions = {
      connection: ENVIRONMENT,
      preview: async () => {
        previewCalls += 1;
        return checked.promise;
      },
      send: async () => {
        sendCalls += 1;
        return SENT;
      },
    };
    const renderer = render(ENTRY, options);
    act(() => {
      latest?.reply("1");
      latest?.reply("2");
    });
    expect(previewCalls).toBe(1);
    await act(async () => {
      checked.resolve(CURRENT);
      await flush();
    });
    expect(sendCalls).toBe(1);
    expect(latest?.state).toEqual({ kind: "sent" });
    expect(latest?.sending).toBe("1");
    act(() => renderer.unmount());
  });

  it("超时中止发送并报 unconfirmed，不自动重发", async () => {
    vi.useFakeTimers();
    const send: typeof replyInboxRequest = (_environment, _request, _input, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      });
    const options: CardReplyOptions = {
      connection: ENVIRONMENT,
      preview: async () => CURRENT,
      send,
      timeoutMs: 50,
    };
    const renderer = render(ENTRY, options);
    act(() => latest?.reply("enter"));
    await act(async () => {
      await flush();
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(latest?.state).toEqual({ kind: "unconfirmed" });
    expect(latest?.sending).toBeUndefined();
    act(() => renderer.unmount());
  });

  it("撤权报 refused：键解锁，留给「回到 Spaces」而不是让用户核对重复", async () => {
    const options: CardReplyOptions = {
      connection: ENVIRONMENT,
      preview: async () => {
        throw new AccessRefused("device_revoked");
      },
      send: async () => SENT,
    };
    const renderer = render(ENTRY, options);
    await act(async () => {
      latest?.reply("1");
      await flush();
    });
    expect(latest?.state).toEqual({ kind: "refused" });
    expect(latest?.sending).toBeUndefined();
    act(() => renderer.unmount());
  });
});
