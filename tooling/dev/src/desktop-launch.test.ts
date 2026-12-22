import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "vitest";
import { z } from "zod";

import { desktopLaunchEnvironment, desktopLaunchSchema } from "./desktop-launch.ts";
import { repositoryRoot } from "./workspace-sources.ts";

const fixture = z
  .object({ valid: z.array(z.unknown()), invalid: z.array(z.unknown()) })
  .parse(
    JSON.parse(
      readFileSync(
        join(repositoryRoot, "apps/desktop/ext/sigo-native/tests/fixtures/dev-launch.json"),
        "utf8",
      ),
    ),
  );

test("the launcher and sigo-native agree on the launch configuration", () => {
  for (const value of fixture.valid) {
    const launch = desktopLaunchSchema.parse(value);
    expect(JSON.parse(desktopLaunchEnvironment(launch).SIGO_DEV_LAUNCH)).toEqual(value);
  }
  const accepted = fixture.invalid.filter((value) => desktopLaunchSchema.safeParse(value).success);
  expect(accepted).toEqual([]);
});
