import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { createElement, type Ref } from "react";
import { beforeEach, vi } from "vitest";

const dismiss = vi.hoisted(() => vi.fn());
const platform = vi.hoisted(() => ({ OS: "ios" }));
export const database = new DatabaseSync(":memory:");
beforeEach(() => {
  if (database.prepare("SELECT 1 FROM sqlite_master WHERE name = 'task_reply'").get())
    database.exec("DELETE FROM task_reply; DELETE FROM task_snapshot;");
});
vi.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 4,
  getItemAsync: async (key: string) => localStorage.getItem(key),
  setItemAsync: async (key: string, value: string) => localStorage.setItem(key, value),
}));
vi.mock("expo-crypto", () => ({
  randomUUID: () => crypto.randomUUID(),
  getRandomBytesAsync: async () => new Uint8Array(32),
}));
vi.mock("expo-sqlite", () => ({
  openDatabaseAsync: async () => ({
    getFirstAsync: async (sql: string, ...args: string[]) =>
      sql.startsWith("PRAGMA cipher_version")
        ? { cipher_version: "test" }
        : database.prepare(sql).get(...args),
    execAsync: async (sql: string) => database.exec(sql),
    getAllAsync: async (sql: string, ...args: string[]) => database.prepare(sql).all(...args),
    runAsync: async (sql: string, ...args: (string | number | string[])[]) =>
      database.prepare(sql).run(...args.flat()),
  }),
}));
vi.mock("../../security/access-scopes.ts", () => ({
  bearerReceipt: (value: string) => createHash("sha256").update(value).digest("hex"),
  mobileAccess: { isClosed: () => false, listen: () => () => undefined },
}));
vi.mock("../../environment/relay.ts", () => ({ prewarmMobileNotification: vi.fn() }));
export const deviceId = crypto.randomUUID();
vi.mock("../../push-notifications.ts", () => ({
  decodePush: vi.fn(),
  readAccountPushDevice: () => Promise.resolve(deviceId),
}));
vi.mock("../workspace-notifications.ts", () => ({ dismissReadTask: dismiss }));
vi.mock("expo-notifications", () => ({
  addNotificationReceivedListener: () => ({ remove: vi.fn() }),
}));
vi.mock("react-native-quick-base64", () => ({
  fromByteArray: (bytes: Uint8Array) => Buffer.from(bytes).toString("base64"),
}));
vi.mock("react-native", async () => {
  const { createElement, useImperativeHandle } = await import("react");
  const host = (name: string) => (props: Record<string, unknown>) =>
    createElement(name, props, props.children as never);
  return {
    Linking: { openURL: vi.fn() },
    Platform: platform,
    View: host("View"),
    Image: host("Image"),
    Modal: host("Modal"),
    ScrollView: ({ ref, ...props }: { ref: Ref<{ scrollTo: () => void }> }) => {
      useImperativeHandle(ref, () => ({ scrollTo: () => undefined }));
      return host("ScrollView")(props);
    },
    KeyboardAvoidingView: host("KeyboardAvoidingView"),
    Text: host("Text"),
    Pressable: host("Pressable"),
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 20, left: 0 }),
}));
vi.mock("../../ui/index.ts", async () => ({
  useCopy: (await import("../../ui/infra/use-copy/useCopy.ts")).useCopy,
  Input: (props: object) => createElement("Input", props),
  Button: (props: object) => createElement("Button", props),
  IconButton: (props: object) => createElement("IconButton", props),
  Skeleton: "Skeleton",
  SkeletonList: "SkeletonList",
}));
vi.mock("../../account/account-client.ts", () => ({
  readBearer: () => Promise.resolve("bearer"),
  readStoredBearer: () => "bearer",
}));
vi.mock("../workspaces-api.ts", () => ({
  mobileWorkspacesApi: () => ({
    client: {
      members: {
        list: () =>
          Promise.resolve([
            { name: "Ada", accountId: "ada", you: true },
            { name: "Bea", accountId: "bea", you: false },
          ]),
      },
    },
  }),
}));

export { dismiss, platform };
