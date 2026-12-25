import type { ShortcutOverride } from "@sigo/keymap";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  applyKeyboardPreferencesBackup,
  readKeyboardPreferencesSnapshot,
  readShortcutOverrides,
  readTerminalExit,
  readTerminalOptionMode,
  saveShortcutOverrides,
  saveTerminalAutoCopy,
  saveTerminalKeyboardCalibration,
  saveTerminalOptionMode,
  restoreKeyboardPreferences,
  useShortcutPreferenceStatus,
  useTerminalAutoCopy,
  useTerminalKeyboardCalibration,
} from "./terminal-keyboard-preferences.ts";

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: { request: async (_key: string, operation: () => unknown) => operation() },
  });
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
});

afterEach(() => {
  Reflect.deleteProperty(navigator, "locks");
  vi.restoreAllMocks();
  localStorage.clear();
});

test("整份导入只改当前范围并保留校准，拒写保留字节完全相同的原配置", async () => {
  const key = "sigo:keyboard:web:linux";
  const otherKey = "sigo:keyboard:desktop:linux";
  const raw =
    '{"version":2, "host":"web", "platform":"linux", "terminalExit":"F12", "autoCopy":true}';
  localStorage.setItem(key, raw);
  localStorage.setItem(
    otherKey,
    '{"version":2,"host":"desktop","platform":"linux","autoCopy":true}',
  );
  const expected = readKeyboardPreferencesSnapshot("web");
  const importFields = {
    autoCopy: false,
    bindings: [{ action: "toggle-sidebar", scope: "terminal", kind: "unbound" }],
  } satisfies { autoCopy: boolean; bindings: ShortcutOverride[] };

  const fail = vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => {
    throw new DOMException("存储已满", "QuotaExceededError");
  });
  expect(await applyKeyboardPreferencesBackup(expected, importFields)).toBe("unavailable");
  expect(localStorage.getItem(key)).toBe(raw);
  fail.mockRestore();

  expect(await applyKeyboardPreferencesBackup(expected, importFields)).toBe("saved");
  expect(JSON.parse(localStorage.getItem(key) ?? "null")).toEqual({
    version: 3,
    host: "web",
    platform: "linux",
    terminalExit: "F12",
    autoCopy: false,
    bindings: [{ action: "toggle-sidebar", scope: "terminal", kind: "unbound" }],
  });
  expect(localStorage.getItem(otherKey)).toBe(
    '{"version":2,"host":"desktop","platform":"linux","autoCopy":true}',
  );
  expect(await restoreKeyboardPreferences(expected)).toBe("changed");
});

test("恢复全部丢弃旧坏记录，Web 必须重新校准有效的退出路径", async () => {
  const key = "sigo:keyboard:web:linux";
  const raw = '{"version":91,"host":"web","platform":"linux","terminalExit":"F12","autoCopy":true}';
  localStorage.setItem(key, raw);
  window.dispatchEvent(new StorageEvent("storage", { key, newValue: raw }));
  const { result } = renderHook(() => ({
    status: useShortcutPreferenceStatus("web"),
    calibration: useTerminalKeyboardCalibration(),
    autoCopy: useTerminalAutoCopy("web"),
  }));

  expect(result.current).toEqual({ status: "version", calibration: "invalid", autoCopy: false });
  expect(localStorage.getItem(key)).toBe(raw);
  await act(async () => {
    expect(await restoreKeyboardPreferences(readKeyboardPreferencesSnapshot("web"))).toBe("saved");
  });
  expect(result.current).toEqual({ status: "ready", calibration: "missing", autoCopy: false });
  expect(JSON.parse(localStorage.getItem(key) ?? "null")).toEqual({
    version: 3,
    host: "web",
    platform: "linux",
    autoCopy: false,
    bindings: [],
  });
});

test("没有 Option 字段的导入保留已存单侧选择，恢复全部保留有效校准", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Macintosh)");
  const key = "sigo:keyboard:web:macos";
  localStorage.setItem(
    key,
    '{"version":3,"host":"web","platform":"macos","terminalExit":"F9","autoCopy":true,"optionMode":"leftAlt","bindings":[]}',
  );
  expect(
    await applyKeyboardPreferencesBackup(readKeyboardPreferencesSnapshot("web"), {
      autoCopy: false,
      bindings: [],
    }),
  ).toBe("saved");
  expect(readTerminalOptionMode("web")).toBe("leftAlt");
  expect(await restoreKeyboardPreferences(readKeyboardPreferencesSnapshot("web"))).toBe("saved");
  expect(JSON.parse(localStorage.getItem(key) ?? "null")).toEqual({
    version: 3,
    host: "web",
    platform: "macos",
    terminalExit: "F9",
    autoCopy: false,
    bindings: [],
  });
});

test("带自动复制偏好的键盘配置保留已校准的 Web 退出键", () => {
  localStorage.setItem(
    "sigo:keyboard:web:linux",
    '{"version":2,"host":"web","platform":"linux","terminalExit":"F12","autoCopy":true}',
  );

  const { result } = renderHook(useTerminalKeyboardCalibration);

  expect(result.current).toBe("F12");
});

test("未校准时可保存自动复制，之后校准不会重置开关", async () => {
  expect(await saveTerminalAutoCopy("web", true)).toBe("saved");
  const { result } = renderHook(() => ({
    calibration: useTerminalKeyboardCalibration(),
    autoCopy: useTerminalAutoCopy("web"),
  }));
  expect(result.current).toEqual({ calibration: "missing", autoCopy: true });

  await act(async () => {
    expect(await saveTerminalKeyboardCalibration("F9")).toBe(true);
  });

  expect(result.current).toEqual({ calibration: "F9", autoCopy: true });
});

test("遇到未知版本时关闭自动复制并保留原始配置", async () => {
  const key = "sigo:keyboard:web:linux";
  const raw = '{"version":3,"host":"web","platform":"linux","terminalExit":"F12","autoCopy":true}';
  localStorage.setItem(key, raw);
  window.dispatchEvent(new StorageEvent("storage", { key, newValue: raw }));

  const { result } = renderHook(() => useTerminalAutoCopy("web"));
  expect(result.current).toBe(false);
  expect(await saveTerminalAutoCopy("web", true)).toBe("invalid");
  expect(localStorage.getItem(key)).toBe(raw);
});
test("从 v2 增加绑定，校准与自动复制仍可分别修改，旧编辑快照不能覆盖新绑定", async () => {
  const key = "sigo:keyboard:web:linux";
  localStorage.setItem(
    key,
    '{"version":2,"host":"web","platform":"linux","terminalExit":"F12","autoCopy":true}',
  );
  const before = readShortcutOverrides("web");
  const entry: ShortcutOverride = {
    action: "toggle-sidebar",
    scope: "terminal",
    kind: "bind",
    trigger: { kind: "physical", code: "KeyY", modifiers: ["Control", "Shift"] },
  };
  expect(await saveShortcutOverrides("web", before, [entry])).toBe("saved");
  expect(await saveShortcutOverrides("web", before, [])).toBe("changed");
  expect(await saveTerminalKeyboardCalibration("F9")).toBe(true);
  expect(await saveTerminalAutoCopy("web", false)).toBe("saved");
  expect(JSON.parse(localStorage.getItem(key) ?? "null")).toEqual({
    version: 3,
    host: "web",
    platform: "linux",
    terminalExit: "F9",
    autoCopy: false,
    bindings: [entry],
  });
  expect(readShortcutOverrides("desktop")).toEqual([]);
});

test("iPad 使用独立 Web 偏好键，避免读取或覆盖 macOS 配置", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (iPad; CPU OS 18_0)");
  const desktopKey = "sigo:keyboard:web:macos";
  const raw = '{"version":2,"host":"web","platform":"macos","autoCopy":true}';
  localStorage.setItem(desktopKey, raw);
  const { result } = renderHook(() => useTerminalAutoCopy("web"));
  expect(result.current).toBe(false);
  await act(async () => {
    expect(await saveTerminalAutoCopy("web", true)).toBe("saved");
  });
  expect(result.current).toBe(true);
  expect(JSON.parse(localStorage.getItem("sigo:keyboard:web:other") ?? "null")).toMatchObject({
    host: "web",
    platform: "other",
    autoCopy: true,
  });
  expect(localStorage.getItem(desktopKey)).toBe(raw);
});

test("Option 偏好按宿主与平台隔离，后续重绑和校准仍保留它", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Macintosh)");
  expect(readTerminalOptionMode("web")).toBe("bothAlt");
  expect(await saveTerminalOptionMode("web", "rightAlt")).toBe("saved");
  expect(await saveTerminalOptionMode("desktop", "bothAlt")).toBe("saved");
  expect(await saveTerminalKeyboardCalibration("F9")).toBe(true);
  expect(
    await saveShortcutOverrides("web", readShortcutOverrides("web"), [
      { action: "word-left", scope: "terminal", kind: "unbound" },
    ]),
  ).toBe("saved");
  expect(readTerminalOptionMode("web")).toBe("rightAlt");
  expect(readTerminalOptionMode("desktop")).toBe("bothAlt");
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
  expect(readTerminalOptionMode("web")).toBe("bothAlt");
  expect(readTerminalOptionMode("desktop")).toBe("bothAlt");
});

test("缺少跨窗口协调时拒绝整份改动，单项偏好与退出校准仍可保存", async () => {
  Reflect.deleteProperty(navigator, "locks");
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Macintosh)");
  const key = "sigo:keyboard:web:macos";
  const raw = '{"version":1,"host":"web","platform":"macos","terminalExit":"F12"}';
  localStorage.setItem(key, raw);
  const expected = readKeyboardPreferencesSnapshot("web");
  expect(await applyKeyboardPreferencesBackup(expected, { bindings: [], autoCopy: true })).toBe(
    "uncoordinated",
  );
  expect(await restoreKeyboardPreferences(expected)).toBe("uncoordinated");
  expect(localStorage.getItem(key)).toBe(raw);
  expect(await saveTerminalAutoCopy("web", true)).toBe("saved");
  expect(await saveTerminalOptionMode("web", "bothAlt")).toBe("saved");
  expect(
    await saveShortcutOverrides("web", readShortcutOverrides("web"), [
      { action: "toggle-sidebar", scope: "terminal", kind: "disabled" },
    ]),
  ).toBe("saved");
  expect(await saveShortcutOverrides("web", readShortcutOverrides("web"), [])).toBe("saved");
  expect(await saveTerminalKeyboardCalibration("F9")).toBe(true);
  expect(JSON.parse(localStorage.getItem(key) ?? "null")).toEqual({
    version: 3,
    host: "web",
    platform: "macos",
    terminalExit: "F9",
    autoCopy: true,
    optionMode: "bothAlt",
    bindings: [],
  });
});

test("桌面旧偏好、导入和全部恢复共用本机退出组合及同一把锁", async () => {
  const key = "sigo:keyboard:desktop:linux";
  const lock = vi.spyOn(navigator.locks, "request");
  localStorage.setItem(key, '{"version":2,"host":"desktop","platform":"linux","autoCopy":true}');
  expect(readTerminalExit("desktop")).toBe("Escape");
  expect(await saveTerminalKeyboardCalibration("F12", "desktop")).toBe(true);
  expect(readTerminalExit("desktop")).toBe("F12");
  expect(readTerminalExit("web")).toBeUndefined();
  const calibrated = readKeyboardPreferencesSnapshot("desktop");
  expect(calibrated.current).toMatchObject({ autoCopy: true, terminalExit: "F12" });
  expect(await applyKeyboardPreferencesBackup(calibrated, { bindings: [], autoCopy: false })).toBe(
    "saved",
  );
  expect(await restoreKeyboardPreferences(calibrated)).toBe("changed");
  expect(await restoreKeyboardPreferences(readKeyboardPreferencesSnapshot("desktop"))).toBe(
    "saved",
  );
  expect(readTerminalExit("desktop")).toBe("F12");
  expect(lock.mock.calls.map(([name]) => name)).toEqual([key, key, key, key]);
});

test("syncs keyboard preferences across windows and keeps the mounted snapshot on failed writes", async () => {
  const key = "sigo:keyboard:web:linux";
  const initial = '{"version":2,"host":"web","platform":"linux","autoCopy":false}';
  const changed = '{"version":2,"host":"web","platform":"linux","autoCopy":true}';
  localStorage.setItem(key, initial);
  window.dispatchEvent(new StorageEvent("storage", { key, newValue: initial }));
  const { result } = renderHook(() => useTerminalAutoCopy("web"));
  expect(result.current).toBe(false);

  act(() => {
    localStorage.setItem(key, changed);
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: changed }));
  });
  expect(result.current).toBe(true);

  vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => {
    throw new Error("Storage is unavailable");
  });
  await act(async () => {
    expect(await saveTerminalAutoCopy("web", false)).toBe("unavailable");
  });
  expect(result.current).toBe(true);
  expect(localStorage.getItem(key)).toBe(changed);
});
