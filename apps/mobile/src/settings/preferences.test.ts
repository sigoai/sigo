import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const key = "sigo.push-done-only-when-away";

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("设置页的本机偏好", () => {
  it("没写过时：只在离开电脑时提醒默认开", async () => {
    const { loadPreferences } = await import("./preferences.ts");
    expect(loadPreferences()).toEqual({ doneOnlyWhenAway: true });
  });

  it("存储里的 1 / 0 读回开关，损坏的值按默认", async () => {
    localStorage.setItem(key, "0");
    const { loadPreferences } = await import("./preferences.ts");
    expect(loadPreferences()).toEqual({ doneOnlyWhenAway: false });
    localStorage.setItem(key, "yes");
    vi.resetModules();
    const next = await import("./preferences.ts");
    expect(next.loadPreferences()).toEqual({ doneOnlyWhenAway: true });
  });

  it("改动写回存储，下次启动读到同一个值", async () => {
    const first = await import("./preferences.ts");
    await first.setPreference("doneOnlyWhenAway", false);
    expect(localStorage.getItem(key)).toBe("0");
    vi.resetModules();
    const next = await import("./preferences.ts");
    expect(next.loadPreferences().doneOnlyWhenAway).toBe(false);
  });

  it("不再读写旧的「接管前确认」键", async () => {
    localStorage.setItem("sigo.confirm-takeover", "1");
    const { loadPreferences, setPreference } = await import("./preferences.ts");
    expect(loadPreferences()).toEqual({ doneOnlyWhenAway: true });
    await setPreference("doneOnlyWhenAway", false);
    expect(localStorage.getItem("sigo.confirm-takeover")).toBe("1");
    expect(localStorage.getItem(key)).toBe("0");
  });

  it("写存储失败时内存回到原值，并把错误抛给调用方", async () => {
    const { loadPreferences, setPreference } = await import("./preferences.ts");
    expect(loadPreferences().doneOnlyWhenAway).toBe(true);
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("SQLite unavailable");
    });
    await expect(setPreference("doneOnlyWhenAway", false)).rejects.toThrow(key);
    expect(loadPreferences().doneOnlyWhenAway).toBe(true);
    expect(localStorage.getItem(key)).toBeNull();
  });
});
