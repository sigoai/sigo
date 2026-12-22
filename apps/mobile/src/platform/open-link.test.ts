import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ openURL: vi.fn(), alert: vi.fn() }));
vi.mock("react-native", () => ({
  Linking: { openURL: native.openURL },
  Alert: { alert: native.alert },
}));

import { openLink } from "./open-link.ts";

it("opens the link and stays quiet when the system accepts it", async () => {
  native.openURL.mockResolvedValueOnce(true);
  await openLink("https://sigo.sh/terms");
  expect(native.openURL).toHaveBeenCalledWith("https://sigo.sh/terms");
  expect(native.alert).not.toHaveBeenCalled();
});

it("says which link could not be opened when no app handles it", async () => {
  native.openURL.mockRejectedValueOnce(new Error("No app"));
  await openLink("mailto:help@sigo.sh");
  expect(native.alert).toHaveBeenCalledWith("Could not open the link", "mailto:help@sigo.sh");
});

it("is the only place that opens a web or mail link", () => {
  const root = join(import.meta.dirname, "..");
  const direct = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(
    (file) =>
      /\.tsx?$/.test(file) &&
      !/\.test\.tsx?$/.test(file) &&
      readFileSync(join(root, file), "utf8").includes("Linking.openURL("),
  );
  // Notification settings open a system page and fall back to the app's own settings.
  expect(direct.toSorted()).toEqual(["platform/open-link.ts", "settings/notification-status.ts"]);
});
