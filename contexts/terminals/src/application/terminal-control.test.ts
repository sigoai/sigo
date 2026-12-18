import { CoreProtocolError, CoreRpcError, type CoreSessions } from "@sigo/environment/server";
import { describe, expect, test } from "vitest";

import type { TerminalControlEvent } from "../contract.ts";
import { TerminalUnavailable } from "../infrastructure/core-directory.ts";
import { TerminalControl } from "./terminal-control.ts";

// Unreachable core, protocol mismatch, or missing terminal count as "unavailable"; all other exceptions are bugs in this layer and must bubble rather than being swallowed as "unavailable".

const REFERENCE = { environmentId: "env-1", coreId: "core-1", terminalId: "t1" };
const GRID = { cols: 80, rows: 24 };
const ME = { kind: "computer" } as const;

/** An active channel's screen output: one snapshot, then nothing until the channel is released. */
async function* snapshotThenWait(signal: AbortSignal) {
  yield { kind: "data" as const, data: new Uint8Array([0x18]) };
  await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
}

function failingCore(error: unknown): CoreSessions {
  const fail = () => Promise.reject(error);
  return { find: fail } as unknown as CoreSessions;
}

function watched(control: TerminalControl) {
  let event: TerminalControlEvent | undefined;
  control.watch(REFERENCE, "s1", (next) => (event = next));
  if (!event) throw new Error("watch 没有给出当前状态");
  return { streamId: event.streamId, generation: event.generation };
}

describe("TerminalControl 只把 core 故障当成不可用", () => {
  const coreFailures: [string, unknown][] = [
    ["终端不在", new TerminalUnavailable()],
    ["core 协议错误", new CoreProtocolError("Incomplete core frame.")],
    ["连接被拒", Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" })],
    ["超时中止", new DOMException("timeout", "TimeoutError")],
  ];
  test.each(coreFailures)("take 遇到%s回 unavailable", async (_name, error) => {
    const control = new TerminalControl(failingCore(error), "env-1");
    await expect(control.take("s1", watched(control), GRID, ME)).resolves.toBe("unavailable");
  });

  test("take 遇到程序缺陷时抛出，且不留下正在建立的租约", async () => {
    const control = new TerminalControl(failingCore(new TypeError("boom")), "env-1");
    const version = watched(control);
    await expect(control.take("s1", version, GRID, ME)).rejects.toThrow(TypeError);
    const fresh = watched(control);
    await expect(control.take("s1", fresh, GRID, ME)).rejects.toThrow(TypeError);
  });

  test("presize 遇到程序缺陷时抛出", async () => {
    const control = new TerminalControl(failingCore(new TypeError("boom")), "env-1");
    let event: TerminalControlEvent | undefined;
    control.watch(REFERENCE, "s1", (next) => (event = next), ME, false);
    const version = { streamId: event!.streamId, generation: event!.generation };
    await expect(control.presize("s1", version, GRID, ME)).rejects.toThrow(TypeError);
  });

  test("presize yields while another stream shows the terminal and reaches core once it is hidden (SIGO-364)", async () => {
    const control = new TerminalControl(failingCore(new TypeError("boom")), "env-1");
    let other: TerminalControlEvent | undefined;
    control.watch(REFERENCE, "s2", (next) => (other ??= next), ME, true);
    let event: TerminalControlEvent | undefined;
    control.watch(REFERENCE, "s1", (next) => (event = next), ME, false);
    const version = { streamId: event!.streamId, generation: event!.generation };
    await expect(control.presize("s1", version, GRID, ME)).resolves.toBe("conflict");
    control.setVisibility("s2", other!.streamId, 1, false);
    await expect(control.presize("s1", version, GRID, ME)).rejects.toThrow(TypeError);
  });

  test("快速回复遇到程序缺陷时抛出，core 故障才回 unavailable", async () => {
    const signal = AbortSignal.timeout(1000);
    const broken = new TerminalControl(failingCore(new TypeError("boom")), "env-1");
    await expect(
      broken.reply(REFERENCE, ME, { kind: "key", key: "enter" }, signal),
    ).rejects.toThrow(TypeError);
    const down = new TerminalControl(failingCore(new CoreProtocolError("x")), "env-1");
    await expect(down.reply(REFERENCE, ME, { kind: "key", key: "enter" }, signal)).resolves.toBe(
      "unavailable",
    );
  });
});

describe("TerminalControl credits a Quick reply", () => {
  const PHONE = { kind: "device", name: "Phone" } as const;
  const KEY = { kind: "key", key: "1" } as const;

  // The agent can leave blocked as soon as the bytes land, before the write call returns (decision 0092 names who answered).
  test("before the write resolves, so a stale check in between names the replier", async () => {
    let seenDuringWrite: unknown;
    let control: TerminalControl;
    const core = {
      coreId: "core-1",
      directory: { terminals: [{ address: "t1", state: "live" }] },
      async input() {
        seenDuringWrite = control.handlerSince(REFERENCE, 0);
      },
    };
    control = new TerminalControl({ find: async () => core } as unknown as CoreSessions, "env-1");
    await expect(control.reply(REFERENCE, PHONE, KEY, AbortSignal.timeout(1000))).resolves.toBe(
      "sent",
    );
    expect(seenDuringWrite).toMatchObject({ holder: PHONE, input: KEY });
    expect(control.handlerSince(REFERENCE, 0)).toMatchObject({ holder: PHONE, input: KEY });
  });

  test("and takes the credit back when nothing was delivered", async () => {
    const control = new TerminalControl(failingCore(new TerminalUnavailable()), "env-1");
    await expect(control.reply(REFERENCE, PHONE, KEY, AbortSignal.timeout(1000))).resolves.toBe(
      "unavailable",
    );
    expect(control.handlerSince(REFERENCE, 0)).toBeNull();
  });
  test("presses a sequence one key at a time, a pause apart, recorded as handled with no input (decision 0141)", async () => {
    const typed: { value: unknown; at: number }[] = [];
    const core = {
      coreId: "core-1",
      directory: { terminals: [{ address: "t1", state: "live" }] },
      async input(_address: string, value: unknown) {
        typed.push({ value, at: Date.now() });
      },
    };
    const control = new TerminalControl(
      { find: async () => core } as unknown as CoreSessions,
      "env-1",
    );
    const sequence = { kind: "keys", keys: ["2", "1", "enter"] } as const;
    await expect(
      control.reply(REFERENCE, PHONE, sequence, AbortSignal.timeout(5000)),
    ).resolves.toBe("sent");
    expect(typed.map((key) => key.value)).toEqual([
      { keys: ["2"] },
      { keys: ["1"] },
      { keys: ["enter"] },
    ]);
    expect((typed[2]?.at ?? 0) - (typed[0]?.at ?? 0)).toBeGreaterThanOrEqual(400);
    // Clients that know only one key or text read who answered, not what.
    expect(control.handlerSince(REFERENCE, 0)).toMatchObject({ holder: PHONE, input: null });
  });

  test("keeps the credit when a sequence fails after a key went in, since the agent may have moved on", async () => {
    let calls = 0;
    const core = {
      coreId: "core-1",
      directory: { terminals: [{ address: "t1", state: "live" }] },
      async input() {
        calls += 1;
        if (calls === 2) throw new TerminalUnavailable();
      },
    };
    const control = new TerminalControl(
      { find: async () => core } as unknown as CoreSessions,
      "env-1",
    );
    await expect(
      control.reply(
        REFERENCE,
        PHONE,
        { kind: "keys", keys: ["1", "2"] },
        AbortSignal.timeout(5000),
      ),
    ).resolves.toBe("unknown");
    expect(control.handlerSince(REFERENCE, 0)).toMatchObject({ holder: PHONE });
  });
});

describe("TerminalControl sends a Chat message", () => {
  const PHONE = { kind: "device", name: "Phone" } as const;
  function control(input: (text: unknown) => Promise<void>) {
    const core = {
      coreId: "core-1",
      directory: { terminals: [{ address: "t1", state: "live" }] },
      input: (_address: string, value: unknown) => input(value),
    };
    return new TerminalControl({ find: async () => core } as unknown as CoreSessions, "env-1");
  }

  test("as a paste core refuses while the agent is blocked, and credits the sender", async () => {
    const typed: unknown[] = [];
    const sender = control(async (value) => void typed.push(value));
    const before = watched(sender);
    await expect(sender.send(REFERENCE, PHONE, "hi", AbortSignal.timeout(1000))).resolves.toBe(
      "sent",
    );
    // The agent's input is emptied first, so nothing left there is sent with the message (decision 0119).
    expect(typed).toEqual([
      { keys: Array(64).fill("ctrl+u") },
      { text: "hi", unlessBlocked: true },
    ]);
    expect(sender.handlerSince(REFERENCE, 0)).toMatchObject({ holder: PHONE, input: null });
    // Nobody held control: the sender now does, so an old observer's version no longer writes.
    expect(watched(sender).generation).not.toBe(before.generation);
  });

  test("maps a blocked agent and a missing terminal, and credits nobody", async () => {
    const typed: unknown[] = [];
    const blocked = control(async (value) => {
      typed.push(value);
      if (typeof value === "object" && value !== null && "text" in value)
        throw new CoreRpcError("blocked", { method: "terminal.send" });
    });
    await expect(blocked.send(REFERENCE, PHONE, "hi", AbortSignal.timeout(1000))).resolves.toBe(
      "blocked",
    );
    expect(blocked.handlerSince(REFERENCE, 0)).toBeNull();
    expect(typed).toHaveLength(2);
    const gone = new TerminalControl(failingCore(new TerminalUnavailable()), "env-1");
    await expect(gone.send(REFERENCE, PHONE, "hi", AbortSignal.timeout(1000))).resolves.toBe(
      "unavailable",
    );
  });
});

describe("TerminalControl stops the agent's turn from Chat (SIGO-511)", () => {
  const PHONE = { kind: "device", name: "Phone" } as const;
  function control(interrupt: () => Promise<{ key: string; outcome: string }>) {
    const core = {
      coreId: "core-1",
      directory: { terminals: [{ address: "t1", state: "live" }] },
      interrupt: (address: string) =>
        address === "t1" ? interrupt() : Promise.reject(new TerminalUnavailable()),
    };
    return new TerminalControl({ find: async () => core } as unknown as CoreSessions, "env-1");
  }

  test("through core's stop key, crediting the stopper like a Chat message", async () => {
    const stopper = control(async () => ({ key: "esc", outcome: "stopped" }));
    const before = watched(stopper);
    await expect(stopper.interrupt(REFERENCE, PHONE, AbortSignal.timeout(1000))).resolves.toBe(
      "stopped",
    );
    expect(stopper.handlerSince(REFERENCE, 0)).toMatchObject({ holder: PHONE, input: null });
    expect(watched(stopper).generation).not.toBe(before.generation);
  });

  test("says so when core did not see the turn stop, and maps a missing terminal", async () => {
    const stubborn = control(async () => ({ key: "esc", outcome: "still_working" }));
    await expect(stubborn.interrupt(REFERENCE, PHONE, AbortSignal.timeout(1000))).resolves.toBe(
      "not_stopped",
    );
    const gone = new TerminalControl(failingCore(new TerminalUnavailable()), "env-1");
    await expect(gone.interrupt(REFERENCE, PHONE, AbortSignal.timeout(1000))).resolves.toBe(
      "unavailable",
    );
    expect(gone.handlerSince(REFERENCE, 0)).toBeNull();
  });
});

describe("TerminalControl answers a question the agent did not stop for (decision 0131)", () => {
  const PHONE = { kind: "device", name: "Phone" } as const;
  function control(input: (value: unknown) => Promise<void>) {
    const core = {
      coreId: "core-1",
      directory: { terminals: [{ address: "t1", state: "live" }] },
      input: (_address: string, value: unknown) => input(value),
    };
    return new TerminalControl({ find: async () => core } as unknown as CoreSessions, "env-1");
  }
  const KEYS = ["shift+left", "2"];
  const signal = () => AbortSignal.timeout(5000);

  test("one key at a time, a pause apart so the panel is drawn first, then credits the answerer", async () => {
    const typed: { value: unknown; at: number }[] = [];
    const answerer = control(async (value) => void typed.push({ value, at: Date.now() }));
    let checks = 0;
    const open = async () => (checks += 1) > 0;
    await expect(answerer.answerQuestion(REFERENCE, PHONE, KEYS, 1, open, signal())).resolves.toBe(
      "sent",
    );
    expect(typed.map((key) => key.value)).toEqual([{ keys: ["shift+left"] }, { keys: ["2"] }]);
    // Codex ignored a digit sent in the same write as the Shift+Left that opened its panel.
    expect((typed[1]?.at ?? 0) - (typed[0]?.at ?? 0)).toBeGreaterThanOrEqual(200);
    expect(checks).toBe(2);
    expect(answerer.handlerSince(REFERENCE, 0)).toMatchObject({ holder: PHONE, input: null });
    // A second answer to the same question finds it typed over since it was asked.
    await expect(answerer.answerQuestion(REFERENCE, PHONE, KEYS, 1, open, signal())).resolves.toBe(
      "stale",
    );
    expect(typed).toHaveLength(2);
  });

  test("stops before a key once the question closed, and credits only what went in", async () => {
    const typed: unknown[] = [];
    const closed = control(async (value) => void typed.push(value));
    await expect(
      closed.answerQuestion(REFERENCE, PHONE, KEYS, 1, async () => false, signal()),
    ).resolves.toBe("stale");
    expect(typed).toEqual([]);
    expect(closed.handlerSince(REFERENCE, 0)).toBeNull();
    // The turn ended between the keys: the digit is not sent into the composer.
    let open = true;
    const closing = control(async (value) => {
      typed.push(value);
      open = false;
    });
    await expect(
      closing.answerQuestion(REFERENCE, PHONE, KEYS, 1, async () => open, signal()),
    ).resolves.toBe("stale");
    expect(typed).toEqual([{ keys: ["shift+left"] }]);
    expect(closing.handlerSince(REFERENCE, 0)).toMatchObject({ holder: PHONE });
  });

  test("claims the question before its first key, so a second device's answer racing it is stale", async () => {
    const typed: unknown[] = [];
    const answerer = control(async (value) => void typed.push(value));
    const open = async () => true;
    const LAPTOP = { kind: "device", name: "Laptop" } as const;
    const [first, second] = await Promise.all([
      answerer.answerQuestion(REFERENCE, PHONE, KEYS, 1, open, signal()),
      answerer.answerQuestion(REFERENCE, LAPTOP, ["shift+left", "1"], 1, open, signal()),
    ]);
    expect([first, second]).toEqual(["sent", "stale"]);
    expect(typed).toEqual([{ keys: ["shift+left"] }, { keys: ["2"] }]);
  });

  test("maps a missing terminal, and gives the claim back", async () => {
    const gone = new TerminalControl(failingCore(new TerminalUnavailable()), "env-1");
    await expect(
      gone.answerQuestion(REFERENCE, PHONE, KEYS, 1, async () => true, signal()),
    ).resolves.toBe("unavailable");
    expect(gone.handlerSince(REFERENCE, 0)).toBeNull();
  });
});

describe("TerminalControl takeover from another holder", () => {
  // hc sizes a terminal to its last active viewer and falls back to 200x120 when none is attached:
  // detaching the previous holder before the taker attaches walks the PTY through that fallback, so the program sees two SIGWINCHes (SIGO-355).
  test("attaches the taker's active viewer before detaching the previous holder", async () => {
    const log: string[] = [];
    const core = {
      coreId: "core-1",
      directory: { terminals: [{ address: "t1", state: "live" }] },
      async openActive(
        _address: string,
        grid: { cols: number; rows: number },
        signal: AbortSignal,
      ) {
        log.push(`attach ${grid.cols}x${grid.rows}`);
        signal.addEventListener("abort", () => log.push(`detach ${grid.cols}x${grid.rows}`));
        return { send: () => true, events: snapshotThenWait(signal) };
      },
    };
    const sessions = { find: async () => core } as unknown as CoreSessions;
    const control = new TerminalControl(sessions, "env-1");
    const version = (session: string) => {
      let event: TerminalControlEvent | undefined;
      control.watch(REFERENCE, session, (next) => (event = next));
      return () => ({ streamId: event!.streamId, generation: event!.generation });
    };
    const first = version("s1");
    const second = version("s2");
    await expect(control.take("s1", first(), { cols: 50, rows: 20 }, ME)).resolves.toMatchObject(
      {},
    );
    await expect(control.take("s2", second(), GRID, ME)).resolves.toMatchObject({});
    expect(log).toEqual(["attach 50x20", "attach 80x24", "detach 50x20"]);
  });
});
