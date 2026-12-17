import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { expect, it } from "vitest";
import { z } from "zod";

const metadata = z.tuple([
  z.string().min(1),
  z.enum(["localStorage", "sessionStorage", "expo-sqlite/kv-store"]),
  z.enum(["device", "service", "environment"]),
]);
const diagnostics = z.object({
  diagnostics: z.array(
    z.object({
      code: z.string(),
      message: z.string(),
      filename: z.string(),
    }),
  ),
});

function registryFromSource(sources) {
  const directory = mkdtempSync(join(tmpdir(), "sigo-persistence-"));
  try {
    const config = join(directory, "oxlint.json");
    writeFileSync(
      config,
      JSON.stringify({
        jsPlugins: [resolve("tooling/check/persisted-store-inventory.mjs")],
        rules: { "inventory/persisted-store": "error" },
      }),
    );
    const result = spawnSync(
      resolve("node_modules/.bin/oxlint"),
      ["--config", config, "--format", "json", "--no-ignore", ...sources],
      { encoding: "utf8" },
    );
    expect(result.stderr).toBe("");
    expect(result.status).toBe(1);
    return diagnostics
      .parse(JSON.parse(result.stdout))
      .diagnostics.flatMap(({ code, filename, message }) => {
        if (code !== "inventory(persisted-store)") return [];
        expect(message.startsWith("["), `${filename}: ${message}`).toBe(true);
        const row = metadata.parse(JSON.parse(message));
        const [, medium] = row;
        const expectedMedia = {
          mobile: ["expo-sqlite/kv-store"],
          web: ["localStorage", "sessionStorage"],
        }[filename.split("/")[1]];
        if (expectedMedia && !expectedMedia.includes(medium))
          throw new Error(
            `${filename}: expected storage medium ${expectedMedia.join(" or ")}, got ${medium}`,
          );
        return [row];
      });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

it("matches every client persisted Store key or prefix and its retention to the dictionary", () => {
  const tracked = execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      "apps",
      "contexts",
      "packages",
    ],
    { encoding: "utf8" },
  );
  const sources = [...new Set(tracked.split("\0"))].filter((file) => {
    if (!/\.[cm]?[jt]sx?$/.test(file) || /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file)) return false;
    if (!existsSync(file)) return false;
    const source = readFileSync(file, "utf8");
    return source.includes("@sigo/state") && source.includes("createPersistedStore");
  });

  const dictionary = readFileSync("docs/agents/storage-dictionary.md", "utf8");
  const section =
    dictionary.split("## Client Persisted Store Registry\n")[1]?.split("\n## ")[0] ?? "";
  const documented = Array.from(
    section.matchAll(/^\| `([^`]+)`\s+\| `([^`]+)`\s+\| `([^`]+)`\s+\|/gm),
    ([, name, medium, retention]) => metadata.parse([name, medium, retention]),
  );
  const declarations = registryFromSource(sources);
  expect(declarations.length).toBeGreaterThan(0);
  expect(new Set(declarations.map(([key]) => key)).size).toBe(declarations.length);
  const byName = ([left], [right]) => left.localeCompare(right);
  expect(documented.sort(byName)).toEqual(declarations.sort(byName));
});
