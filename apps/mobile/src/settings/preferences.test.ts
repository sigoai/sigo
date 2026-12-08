import { beforeEach, describe, expect, it, vi } from "vitest";

const stored = new Map<string, string>();
let failWrites = false;
vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(async (key: string) => stored.get(key) ?? null),
  setItemAsync: vi.fn(async (key: string, value: string) => {
    if (failWrites) throw new Error("keychain unavailable");
    stored.set(key, value);
  }),
}));

beforeEach(() => {
  stored.clear();
  failWrites = false;
  vi.resetModules();
});

describe("设置页的本机偏好", () => {
  it("没写过时：只在离开电脑时提醒默认开", async () => {
    const { loadPreferences } = await import("./preferences.ts");
    expect(await loadPreferences()).toEqual({ doneOnlyWhenAway: true });
  });

  it("存储里的 1 / 0 读回开关，损坏的值按默认", async () => {
    stored.set("sigo.push-done-only-when-away", "0");
    const { loadPreferences } = await import("./preferences.ts");
    expect(await loadPreferences()).toEqual({ doneOnlyWhenAway: false });
    stored.set("sigo.push-done-only-when-away", "yes");
    vi.resetModules();
    const next = await import("./preferences.ts");
    expect(await next.loadPreferences()).toEqual({ doneOnlyWhenAway: true });
  });

  it("改动写回存储，下次启动读到同一个值", async () => {
    const first = await import("./preferences.ts");
    await first.setPreference("doneOnlyWhenAway", false);
    expect(stored.get("sigo.push-done-only-when-away")).toBe("0");
    vi.resetModules();
    const next = await import("./preferences.ts");
    expect((await next.loadPreferences()).doneOnlyWhenAway).toBe(false);
  });

  it("不再读写旧的「接管前确认」键", async () => {
    stored.set("sigo.confirm-takeover", "1");
    const { loadPreferences, setPreference } = await import("./preferences.ts");
    expect(await loadPreferences()).toEqual({ doneOnlyWhenAway: true });
    await setPreference("doneOnlyWhenAway", false);
    expect(stored.get("sigo.confirm-takeover")).toBe("1");
    expect(stored.get("sigo.push-done-only-when-away")).toBe("0");
  });

  it("写存储失败时内存回到原值，并把错误抛给调用方", async () => {
    const { loadPreferences, setPreference } = await import("./preferences.ts");
    expect((await loadPreferences()).doneOnlyWhenAway).toBe(true);
    failWrites = true;
    await expect(setPreference("doneOnlyWhenAway", false)).rejects.toThrow("keychain unavailable");
    expect((await loadPreferences()).doneOnlyWhenAway).toBe(true);
    expect(stored.has("sigo.push-done-only-when-away")).toBe(false);
  });
});
