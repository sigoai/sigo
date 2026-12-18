import { beforeEach, expect, it, vi } from "vitest";

const { secure, sqlite, fail } = vi.hoisted(() => ({
  secure: new Map<string, string>(),
  sqlite: new Map<string, string>(),
  fail: { write: "", remove: "", sqliteRemove: "" },
}));

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(async (key: string) => secure.get(key) ?? null),
  deleteItemAsync: vi.fn(async (key: string) => {
    if (fail.remove === key) throw new Error("SecureStore unavailable");
    secure.delete(key);
  }),
}));

vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getItemSync: (key: string) => sqlite.get(key) ?? null,
    setItemSync: (key: string, value: string) => {
      if (fail.write === key) throw new Error("SQLite unavailable");
      sqlite.set(key, value);
    },
    removeItemSync: (key: string) => {
      if (fail.sqliteRemove === key) throw new Error("SQLite unavailable");
      sqlite.delete(key);
    },
  },
}));

const link =
  "sigo://remote?environment=e&core=c&terminal=t&service=https%3A%2F%2Fsigo.example&remote=e";

beforeEach(() => {
  secure.clear();
  sqlite.clear();
  fail.write = "";
  fail.remove = "";
  fail.sqliteRemove = "";
  vi.clearAllMocks();
  vi.resetModules();
});

it("synchronously exposes the four validated legacy preferences and removes the retired last-terminal key after migration", async () => {
  const secrets = ["sigo.account", "sigo.device-key", "sigo.push-key", "sigo.snapshot-key"];
  for (const key of secrets) secure.set(key, "credential");
  secure.set("sigo.service", "https://sigo.example");
  secure.set("sigo.last-terminal-link", link + "&unexpected=credential");
  secure.set("sigo.push-done-only-when-away", "0");
  secure.set("sigo.push-preference-pending", '{"https://sigo.example":["computer"]}');
  secure.set("sigo.bots-prefs", '{"pinned":["env:bot","env:bot"],"private":"credential"}');
  const storage = await import("./preferences-storage.ts");
  const {
    migrateMobilePreferences,
    serviceChoiceStore,
    pushPreferenceStore,
    pendingPreferenceStore,
    botPreferencesStore,
  } = storage;
  expect("lastTerminalStore" in storage).toBe(false);
  expect("lastTerminalInScope" in storage).toBe(false);

  await migrateMobilePreferences();
  expect(serviceChoiceStore.getState()).toBe("https://sigo.example");
  expect(pushPreferenceStore.getState()).toBe(false);
  expect(pendingPreferenceStore.getState()).toEqual({ "https://sigo.example": ["computer"] });
  expect(botPreferencesStore.getState()).toEqual({ muted: [], pinned: ["env:bot"] });
  expect(sqlite.has("sigo.last-terminal-link")).toBe(false);

  const { getItemAsync, deleteItemAsync } = await import("expo-secure-store");
  expect([...secure.keys()]).toEqual(secrets);
  expect([...sqlite.values()].join()).not.toContain("credential");
  expect(getItemAsync).toHaveBeenCalledTimes(5);
  expect(deleteItemAsync).toHaveBeenCalledTimes(5);
  await migrateMobilePreferences();
  expect(getItemAsync).toHaveBeenCalledTimes(5);
});

it("keeps a newer SQLite value and removes invalid legacy preferences", async () => {
  sqlite.set("sigo.service", "https://new.example");
  secure.set("sigo.service", "https://old.example");
  secure.set("sigo.last-terminal-link", "https://example.com");
  secure.set("sigo.push-done-only-when-away", "yes");
  secure.set("sigo.push-preference-pending", '{"http://unsafe.example":["computer"]}');
  secure.set("sigo.bots-prefs", "{broken json");
  const {
    migrateMobilePreferences,
    serviceChoiceStore,
    pushPreferenceStore,
    pendingPreferenceStore,
    botPreferencesStore,
  } = await import("./preferences-storage.ts");
  await migrateMobilePreferences();
  expect(secure.size).toBe(0);
  expect(sqlite.has("sigo.last-terminal-link")).toBe(false);
  expect(serviceChoiceStore.getState()).toBe("https://new.example");
  expect(pushPreferenceStore.getState()).toBe(true);
  expect(pendingPreferenceStore.getState()).toEqual({});
  expect(botPreferencesStore.getState()).toEqual({ muted: [], pinned: [] });
});

it("retries a failed write or delete without losing legacy data or replaying a migrated choice", async () => {
  const { migrateMobilePreferences, pushPreferenceStore, serviceChoiceStore } =
    await import("./preferences-storage.ts");
  secure.set("sigo.push-done-only-when-away", "0");
  secure.set("sigo.service", "https://old.example");
  fail.write = "sigo.push-done-only-when-away";
  fail.remove = "sigo.service";
  await migrateMobilePreferences();
  expect(pushPreferenceStore.getState()).toBe(true);
  expect(serviceChoiceStore.getState()).toBe("https://old.example");
  expect(secure.get("sigo.push-done-only-when-away")).toBe("0");
  expect(secure.get("sigo.service")).toBe("https://old.example");

  serviceChoiceStore.setState(null);
  fail.write = "";
  fail.remove = "";
  await migrateMobilePreferences();
  expect(pushPreferenceStore.getState()).toBe(false);
  expect(serviceChoiceStore.getState()).toBeNull();
  expect(secure.size).toBe(0);
});

it("rejects invalid SQLite service value and retains the last good value on write failure", async () => {
  sqlite.set("sigo.service", "https://user:non-secret-test@example.com");
  const { loadServiceChoice, officialService, saveServiceChoice } =
    await import("../account/service-choice.ts");

  expect(loadServiceChoice()).toEqual(officialService);
  saveServiceChoice(new URL("https://sigo.example"));

  fail.write = "sigo.service";
  expect(() => saveServiceChoice(new URL("https://other.example"))).toThrow("sigo.service");
  expect(loadServiceChoice()?.origin).toBe("https://sigo.example");
});

it("safely removes or ignores a leftover SQLite last-terminal key on upgraded devices", async () => {
  sqlite.set("sigo.preferences-migrated", "true");
  sqlite.set("sigo.last-terminal-link", link);
  const { migrateMobilePreferences } = await import("./preferences-storage.ts");
  await migrateMobilePreferences();
  expect(sqlite.has("sigo.last-terminal-link")).toBe(false);

  const { getItemAsync } = await import("expo-secure-store");
  expect(getItemAsync).not.toHaveBeenCalled();

  vi.resetModules();
  sqlite.set("sigo.last-terminal-link", link);
  fail.sqliteRemove = "sigo.last-terminal-link";
  const next = await import("./preferences-storage.ts");
  await expect(next.migrateMobilePreferences()).resolves.toBeUndefined();
});

it("remembers the view chosen per terminal across a restart, for the latest 100 terminals", async () => {
  const terminal = (terminalId: string) => ({ environmentId: "e", coreId: "c", terminalId });
  const first = await import("./preferences-storage.ts");
  first.chooseTerminalView(terminal("t0"), "terminal");
  for (let i = 1; i <= 100; i++) first.chooseTerminalView(terminal(`t${i}`), "chat");
  first.chooseTerminalView(terminal("t100"), "terminal");

  vi.resetModules();
  const { chosenTerminalView } = await import("./preferences-storage.ts");
  expect(chosenTerminalView(terminal("t100"))).toBe("terminal");
  expect(chosenTerminalView(terminal("t1"))).toBe("chat");
  // The oldest choice made room; a terminal without one opens on the phone's default.
  expect(chosenTerminalView(terminal("t0"))).toBeUndefined();
});
