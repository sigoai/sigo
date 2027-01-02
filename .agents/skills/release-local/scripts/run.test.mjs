import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { afterEach, beforeEach, expect, test } from "vitest";

import { cleanEnvironment, duration, readOutput, releaseId, withChains } from "./run.mjs";

let directory;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "sigo-release-local-test-"));
});
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

const script = (code) => ({ command: [process.execPath, "-e", code] });
const chain = (name, ...steps) => ({
  name,
  log: join(directory, `${name}.log`),
  cwd: directory,
  steps,
});
const options = { env: { PATH: process.env.PATH }, log: () => {} };

test("a build and a check never see credentials or the settings of a development shell", () => {
  expect(
    cleanEnvironment({
      PATH: "/bin",
      HOME: "/Users/me",
      CLOUDFLARE_API_TOKEN: "secret",
      GITHUB_TOKEN: "secret",
      SIGO_RELEASE_SHA: "other",
      VITE_SIGO_TEST_HOOKS: "1",
      TURBO_FORCE: "1",
      CI: "1",
    }),
  ).toEqual({ PATH: "/bin", HOME: "/Users/me" });
});

test("names a release by its time in UTC", () => {
  expect(releaseId(new Date("2027-01-02T23:15:07.123Z"))).toBe("local-20270102-231507");
});

test("reads the last value of a script output and refuses a missing one", () => {
  expect(readOutput("units=web\nplan={}\nunits=service,web\n", "units")).toBe("service,web");
  expect(readOutput("units=\n", "units")).toBe("");
  expect(() => readOutput("units=web\n", "plan")).toThrow("gave no plan");
});

test("writes short durations", () => {
  expect(duration(4_400)).toBe("4s");
  expect(duration(125_000)).toBe("2m 5s");
});

test("the first failure stops the chains beside it and what should come next", async () => {
  const started = Date.now();
  const failing = withChains(options, async (run) => {
    const slow = chain(
      "slow",
      script("setTimeout(() => {}, 60_000)"),
      script("console.log('next')"),
    );
    const broken = chain("broken", script("console.error('the reason'); process.exit(3)"));
    await Promise.all([run([slow]), run([broken])]);
  });
  await expect(failing).rejects.toThrow(/the reason[\s\S]*broken failed\. Full log: /);
  expect(Date.now() - started).toBeLessThan(30_000);
  expect(readFileSync(join(directory, "slow.log"), "utf8")).toBe("");
});

test("steps of a chain run in order with their own environment", async () => {
  const print = { ...script("console.log(process.env.NAME ?? 'none')"), env: { NAME: "one" } };
  await withChains(options, (run) =>
    run([chain("ordered", print, script("console.log(process.env.NAME ?? 'none')"))]),
  );
  expect(readFileSync(join(directory, "ordered.log"), "utf8")).toBe("one\nnone\n");
});
