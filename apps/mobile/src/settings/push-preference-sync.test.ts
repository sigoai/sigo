import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const service = new URL("https://sigo.example");
const signal = new AbortController().signal;

describe("只在离开电脑时提醒：离线电脑的补登记", () => {
  it("离线时改开关，电脑上线后补登记一次，之后不再重复", async () => {
    const { flushPreferencePending, markPreferencePending } =
      await import("./push-preference-sync.ts");
    const registered: string[] = [];
    const sync = async (ids: readonly string[]) => {
      registered.push(...ids);
      return true;
    };

    // mac-a is online and mac-b is offline when toggling the switch.
    await markPreferencePending(service, ["mac-a", "mac-b"]);
    await flushPreferencePending(service, ["mac-a"], signal, sync);
    expect(registered).toEqual(["mac-a"]);

    // mac-b comes online: backfill registration once; subsequent triggers do not duplicate.
    await flushPreferencePending(service, ["mac-a", "mac-b"], signal, sync);
    await flushPreferencePending(service, ["mac-a", "mac-b"], signal, sync);
    expect(registered).toEqual(["mac-a", "mac-b"]);
  });

  it("系统没允许通知或登记失败时保留待同步，下次连上再补", async () => {
    const { flushPreferencePending, markPreferencePending } =
      await import("./push-preference-sync.ts");
    await markPreferencePending(service, ["mac-b"]);

    await flushPreferencePending(service, ["mac-b"], signal, async () => false);
    await expect(
      flushPreferencePending(service, ["mac-b"], signal, async () => {
        throw new Error("relay unreachable");
      }),
    ).rejects.toThrow("relay unreachable");

    const registered: string[] = [];
    await flushPreferencePending(service, ["mac-b"], signal, async (ids) => {
      registered.push(...ids);
      return true;
    });
    expect(registered).toEqual(["mac-b"]);
  });

  it("待同步记录跨启动保留，其他服务的电脑不受影响", async () => {
    const first = await import("./push-preference-sync.ts");
    await first.markPreferencePending(service, ["mac-b"]);
    await first.markPreferencePending(new URL("https://self.example"), ["box"]);
    vi.resetModules();
    const next = await import("./push-preference-sync.ts");
    const registered: string[] = [];
    await next.flushPreferencePending(service, ["mac-b", "box"], signal, async (ids) => {
      registered.push(...ids);
      return true;
    });
    expect(registered).toEqual(["mac-b"]);
  });
});

it("ignores corrupt pending data and keeps the queue after a failed write", async () => {
  const key = "sigo.push-preference-pending";
  localStorage.setItem(key, '{"https://sigo.example":[""]}');
  const { flushPreferencePending, markPreferencePending } =
    await import("./push-preference-sync.ts");
  const sync = vi.fn(async () => true);
  await flushPreferencePending(service, ["mac-b"], signal, sync);
  expect(sync).not.toHaveBeenCalled();

  await markPreferencePending(service, ["mac-a"]);
  const write = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new Error("SQLite unavailable");
  });
  await expect(markPreferencePending(service, ["mac-b"])).rejects.toThrow(key);
  write.mockRestore();
  await flushPreferencePending(service, ["mac-a", "mac-b"], signal, sync);
  expect(sync).toHaveBeenCalledExactlyOnceWith(["mac-a"], signal);
});
