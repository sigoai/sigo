import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "vitest";

import {
  buildArgs,
  developerDirOverride,
  parseShipArgs,
  shipEnv,
  submitAndTag,
  submitArgs,
  submitIos,
} from "./ship-ios-config.mjs";

const ios = {
  ascApiKeyPath: "./credentials/asc-api-key.p8",
  ascApiKeyId: "KEY",
  ascApiKeyIssuerId: "ISSUER",
  ascAppId: "123",
  appleTeamId: "TEAM",
};

describe("ship:ios flags", () => {
  test("defaults to a non-interactive build followed by submit", () => {
    expect(parseShipArgs([])).toEqual({ interactive: false, submit: true });
  });

  test("accepts --interactive and --no-submit", () => {
    expect(parseShipArgs(["--interactive", "--no-submit"])).toEqual({
      interactive: true,
      submit: false,
    });
  });

  test("rejects unknown flags instead of ignoring them", () => {
    expect(() => parseShipArgs(["--profile=preview"])).toThrow("Unknown flag --profile=preview");
  });
});

describe("eas.json submit profile", () => {
  test("returns the production iOS submit config", () => {
    expect(submitIos({ submit: { production: { ios } } })).toBe(ios);
  });

  test("names every missing field before a build starts", () => {
    expect(() =>
      submitIos({
        submit: { production: { ios: { ...ios, ascAppId: "", appleTeamId: undefined } } },
      }),
    ).toThrow("ascAppId, appleTeamId");
  });
});

describe("Xcode selection", () => {
  test("keeps the current selection when it is a full Xcode", () => {
    expect(
      developerDirOverride({
        env: {},
        selected: "/Applications/Xcode.app/Contents/Developer",
        xcodeApps: ["/Applications/Xcode.app"],
      }),
    ).toBeUndefined();
  });

  test("respects an explicit DEVELOPER_DIR", () => {
    expect(
      developerDirOverride({
        env: { DEVELOPER_DIR: "/custom" },
        selected: "/Library/Developer/CommandLineTools",
        xcodeApps: ["/Applications/Xcode-27.1.0.app"],
      }),
    ).toBeUndefined();
  });

  test("switches from Command Line Tools to the newest installed Xcode", () => {
    expect(
      developerDirOverride({
        env: {},
        selected: "/Library/Developer/CommandLineTools",
        xcodeApps: ["/Applications/Xcode-26.4.0.app", "/Applications/Xcode-27.1.0.app"],
      }),
    ).toBe("/Applications/Xcode-27.1.0.app/Contents/Developer");
  });

  test("fails when only Command Line Tools exist", () => {
    expect(() =>
      developerDirOverride({
        env: {},
        selected: "/Library/Developer/CommandLineTools",
        xcodeApps: [],
      }),
    ).toThrow("no /Applications/Xcode*.app");
  });
});

describe("eas invocation", () => {
  test("authenticates with the App Store Connect API key and the individual team type", () => {
    const env = shipEnv({
      baseEnv: { PATH: "/bin" },
      ios,
      mobileRoot: "/repo/apps/mobile",
      home: "/Users/me",
    });
    expect(env).toMatchObject({
      PATH: "/bin",
      npm_config_cache: "/Users/me/.eas-npm-cache",
      EXPO_ASC_API_KEY_PATH: "/repo/apps/mobile/credentials/asc-api-key.p8",
      EXPO_ASC_KEY_ID: "KEY",
      EXPO_ASC_ISSUER_ID: "ISSUER",
      EXPO_APPLE_TEAM_ID: "TEAM",
      EXPO_APPLE_TEAM_TYPE: "INDIVIDUAL",
    });
    expect(env).not.toHaveProperty("DEVELOPER_DIR");
  });

  test("keeps an npm cache the caller already chose", () => {
    const env = shipEnv({
      baseEnv: { npm_config_cache: "/tmp/npm" },
      ios,
      mobileRoot: "/m",
      home: "/Users/me",
    });
    expect(env.npm_config_cache).toBe("/tmp/npm");
  });

  test("passes DEVELOPER_DIR only when an override is chosen", () => {
    const env = shipEnv({
      baseEnv: {},
      ios,
      mobileRoot: "/m",
      home: "/Users/me",
      developerDir: "/X/Contents/Developer",
    });
    expect(env.DEVELOPER_DIR).toBe("/X/Contents/Developer");
  });

  test("builds locally with the production profile and is non-interactive by default", () => {
    expect(buildArgs({ interactive: false, output: "/m/build/a.ipa" })).toEqual([
      "build",
      "--platform",
      "ios",
      "--profile",
      "production",
      "--local",
      "--output",
      "/m/build/a.ipa",
      "--non-interactive",
    ]);
    expect(buildArgs({ interactive: true, output: "/m/build/a.ipa" })).not.toContain(
      "--non-interactive",
    );
  });

  test("submits the built ipa with the production submit profile", () => {
    expect(submitArgs({ path: "/m/build/a.ipa" })).toEqual([
      "submit",
      "--platform",
      "ios",
      "--profile",
      "production",
      "--path",
      "/m/build/a.ipa",
      "--non-interactive",
    ]);
  });
});

test("only an accepted upload tags its build commit, once, and publishes the tag for CI", () => {
  const cwd = mkdtempSync(join(tmpdir(), "sigo-ios-upload-"));
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  try {
    git("init", "-q");
    git("init", "-q", "--bare", "origin.git");
    git("remote", "add", "origin", "origin.git");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.com");
    git("commit", "--allow-empty", "-m", "build");
    const commit = git("rev-parse", "HEAD");
    const build = { cwd, commit, path: "sigo.ipa", version: "0.1.0", build: "52" };
    expect(() =>
      submitAndTag(build, () => {
        throw new Error("Rejected");
      }),
    ).toThrow("Rejected");
    expect(git("tag")).toBe("");
    const submit = (args) => expect(args).toEqual(submitArgs({ path: "sigo.ipa" }));
    submitAndTag(build, submit);
    submitAndTag(build, submit);
    expect(git("tag")).toBe("mobile-v0.1.0-52");
    expect(git("cat-file", "-t", "mobile-v0.1.0-52")).toBe("tag");
    expect(git("rev-list", "-1", "mobile-v0.1.0-52")).toBe(commit);
    expect(git("--git-dir=origin.git", "tag")).toBe("mobile-v0.1.0-52");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
