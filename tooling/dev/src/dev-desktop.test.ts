import { expect, test } from "vitest";

import { devDesktopEnvironment } from "./dev-desktop.ts";

const options = {
  webOrigin: "http://127.0.0.1:5173",
  stateDirectory: "/tmp/sigo-state",
  userData: "/tmp/sigo-electron",
  coreSocket: "/tmp/sigo-core.sock",
};

test("development desktop defaults to the official account service", () => {
  expect(devDesktopEnvironment(options, {})["SIGO_SERVICE_ORIGIN"]).toBe("https://api.sigo.sh");
});

test("development desktop respects configured account service overrides", () => {
  const env = { VITE_SIGO_OFFICIAL_SERVICE: "https://api.staging.sigo.sh" };
  expect(devDesktopEnvironment(options, env)["SIGO_SERVICE_ORIGIN"]).toBe(
    "https://api.staging.sigo.sh",
  );
  expect(
    devDesktopEnvironment(options, {
      ...env,
      SIGO_SERVICE_ORIGIN: "https://accounts.example.com",
    })["SIGO_SERVICE_ORIGIN"],
  ).toBe("https://accounts.example.com");
});
