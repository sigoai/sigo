import { expect, test } from "vitest";

import { devDesktopArguments, devDesktopEnvironment } from "./dev-desktop.ts";

const options = {
  launch: { webOrigin: "http://127.0.0.1:5173", webData: "instance" as const },
  stateDirectory: "/tmp/sigo-state",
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

test("agent mode defaults to staging, keeps SIGO_SERVICE_ORIGIN overrides, and hands the token to Desktop only", () => {
  const agent = { token: "token-from-env-local" };
  const staged = devDesktopEnvironment({ ...options, agent }, {});
  expect(staged["SIGO_SERVICE_ORIGIN"]).toBe("https://api.staging.sigo.sh");
  expect(staged["SIGO_TOKEN"]).toBe("token-from-env-local");
  // VITE_SIGO_OFFICIAL_SERVICE does not steer agent mode; only SIGO_SERVICE_ORIGIN does.
  expect(
    devDesktopEnvironment(
      { ...options, agent },
      { VITE_SIGO_OFFICIAL_SERVICE: "https://api.sigo.sh" },
    )["SIGO_SERVICE_ORIGIN"],
  ).toBe("https://api.staging.sigo.sh");
  expect(
    devDesktopEnvironment({ ...options, agent }, { SIGO_SERVICE_ORIGIN: "http://127.0.0.1:8787" })[
      "SIGO_SERVICE_ORIGIN"
    ],
  ).toBe("http://127.0.0.1:8787");
});

test("without agent mode an inherited SIGO_TOKEN never reaches Desktop", () => {
  expect(devDesktopEnvironment(options, { SIGO_TOKEN: "inherited" })["SIGO_TOKEN"]).toBeUndefined();
});

test("signed-out startup uses the isolated Keychain and drops inherited credentials", () => {
  const env = { SIGO_DEV_KEYCHAIN: "system", SIGO_TOKEN: "inherited" };
  const signedOut = devDesktopEnvironment({ ...options, signedOut: true }, env);
  expect(signedOut["SIGO_DEV_KEYCHAIN"]).toBeUndefined();
  expect(signedOut["SIGO_TOKEN"]).toBeUndefined();
  expect(devDesktopEnvironment(options, {})["SIGO_DEV_KEYCHAIN"]).toBe("system");
});

test("Desktop launch arguments put the signing identity before app arguments", () => {
  const script = "/repo/apps/desktop/scripts/nsh-cli.mjs";
  expect(devDesktopArguments(script, {})).toEqual([script, "run"]);
  expect(devDesktopArguments(script, { agent: { token: "t" } })).toEqual([
    script,
    "run",
    "--",
    "--agent",
  ]);
  expect(devDesktopArguments(script, { agent: { token: "t" }, signingIdentity: "ID" })).toEqual([
    script,
    "run",
    "--sign",
    "ID",
    "--",
    "--agent",
  ]);
});
