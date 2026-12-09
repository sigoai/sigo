import { createHash } from "node:crypto";
import { relative, sep } from "node:path";

import { z } from "zod";

const identity = z.tuple([z.string().min(1), z.string().min(1)]).rest(z.string().min(1));
const identities = z.array(identity);

export function auditShardCoverage(expected, shards) {
  const problems = [];
  const expectedKeys = new Set();
  const assigned = new Set();
  for (const entry of expected) {
    const key = JSON.stringify(entry);
    if (expectedKeys.has(key)) problems.push(`Duplicate discovery ${key}`);
    expectedKeys.add(key);
  }
  if (!expectedKeys.size) problems.push("Discovery is empty");
  for (const [index, shard] of shards.entries()) {
    if (!shard.length) problems.push(`Shard ${index + 1} is empty`);
    for (const entry of shard) {
      const key = JSON.stringify(entry);
      if (assigned.has(key)) problems.push(`Duplicate assignment ${key}`);
      if (!expectedKeys.has(key)) problems.push(`Unexpected assignment ${key}`);
      assigned.add(key);
    }
  }
  for (const key of expectedKeys) {
    if (!assigned.has(key)) problems.push(`Missing assignment ${key}`);
  }
  return problems;
}

export function coverageDigest(entries) {
  const sorted = identities
    .parse(entries)
    .map((entry) => JSON.stringify(entry))
    .sort();
  return createHash("sha256").update(JSON.stringify(sorted)).digest("hex");
}

const playwrightSuite = z.object({
  specs: z
    .array(
      z.object({
        id: z.string().min(1),
        file: z.string().min(1),
        tests: z.array(z.object({ projectName: z.string().min(1) })),
      }),
    )
    .optional(),
  get suites() {
    return z.array(playwrightSuite).optional();
  },
});
const playwrightReport = z.object({
  suites: z.array(playwrightSuite),
  errors: z.array(z.unknown()).length(0),
});

function playwrightSuiteEntries(suite) {
  return [
    ...(suite.specs ?? []).flatMap(({ id, file, tests }) =>
      tests.map(({ projectName }) => [file, projectName, id]),
    ),
    ...(suite.suites ?? []).flatMap(playwrightSuiteEntries),
  ];
}

export function playwrightEntries(report) {
  return playwrightReport.parse(report).suites.flatMap(playwrightSuiteEntries);
}

const vitestFiles = z.array(
  z.object({
    file: z.string().min(1),
    projectName: z.string().min(1),
  }),
);

export function vitestEntries(report) {
  return vitestFiles
    .parse(report)
    .map(({ file, projectName }) => [
      relative(process.cwd(), file).split(sep).join("/"),
      projectName,
    ]);
}
