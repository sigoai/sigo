import { describe, expect, test } from "vitest";

import { iosProjectProblem, podsStale } from "./ios-native.mjs";

const pbxproj = (id) => `
		buildSettings = {
				PRODUCT_BUNDLE_IDENTIFIER = ${id};
		};
		buildSettings = {
				PRODUCT_BUNDLE_IDENTIFIER = "${id}";
		};`;

describe("iOS 原生工程自检", () => {
  test("工程包名与 app.json 一致时通过", () => {
    expect(iosProjectProblem({ expected: "sh.sigo.app", pbxproj: pbxproj("sh.sigo.app") })).toBe(
      undefined,
    );
  });

  test("改名后工程仍是旧包名时，提示重新生成原生工程", () => {
    const problem = iosProjectProblem({
      expected: "sh.sigo.app",
      pbxproj: pbxproj("com.example.oldapp"),
    });
    expect(problem).toContain("com.example.oldapp");
    expect(problem).toContain("sh.sigo.app");
    expect(problem).toContain("expo prebuild --platform ios --clean");
  });

  test("Pods 早于 GhosttyKit.xcframework 时需要重新 pod install", () => {
    expect(podsStale({ podfileLock: 1_000, framework: 2_000 })).toBe(true);
    expect(podsStale({ podfileLock: 3_000, framework: 2_000 })).toBe(false);
  });
});
