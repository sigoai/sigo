// Deterministic Longest Processing Time (LPT) file-level E2E shard balancer.
// Keeps every test in a spec file together on the same shard so serial describes
// and file-scoped hooks retain their exact execution semantics.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { z } from "zod";

export const DEFAULT_E2E_TIMINGS_PATH = fileURLToPath(
  new URL("./e2e-timings.json", import.meta.url),
);

const DEFAULT_FALLBACK_SECONDS = 10;

const suiteTimingsSchema = z.object({
  defaultSeconds: z.number().positive(),
  files: z.record(z.string().min(1), z.number().nonnegative()),
});

const timingsDocumentSchema = z.object({
  version: z.literal(1),
  source: z.string().min(1).optional(),
  suites: z.record(z.string().min(1), suiteTimingsSchema),
});

const positiveShardCount = z.number().int().min(1);

export function normalizeSpecPath(filePath) {
  return String(filePath).replace(/\\/g, "/").replace(/^\.\//, "");
}

function compareAscii(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function medianSeconds(values, fallback = DEFAULT_FALLBACK_SECONDS) {
  const finite = values
    .filter((value) => typeof value === "number" && Number.isFinite(value) && value >= 0)
    .sort((left, right) => left - right);
  if (!finite.length) return fallback;
  const positive = finite.filter((value) => value > 0);
  const pool = positive.length ? positive : finite;
  const middle = Math.floor(pool.length / 2);
  return pool.length % 2 === 1 ? pool[middle] : (pool[middle - 1] + pool[middle]) / 2;
}

function normalizeTimingsInput(timings) {
  if (!timings || typeof timings !== "object") {
    return { defaultSeconds: DEFAULT_FALLBACK_SECONDS, files: {} };
  }
  const structured = Object.hasOwn(timings, "files") || Object.hasOwn(timings, "defaultSeconds");
  const rawFiles = structured ? (timings.files ?? {}) : timings;
  const files = {};
  for (const [key, value] of Object.entries(rawFiles)) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      files[normalizeSpecPath(key)] = value;
    }
  }
  const configuredDefault = structured ? timings.defaultSeconds : undefined;
  const defaultSeconds =
    typeof configuredDefault === "number" &&
    Number.isFinite(configuredDefault) &&
    configuredDefault > 0
      ? configuredDefault
      : medianSeconds(Object.values(files), DEFAULT_FALLBACK_SECONDS);
  return { defaultSeconds, files };
}

export function loadE2eSuiteTimings(suiteName, timingsPath = DEFAULT_E2E_TIMINGS_PATH) {
  const document = timingsDocumentSchema.parse(JSON.parse(readFileSync(timingsPath, "utf8")));
  const suiteTimings = document.suites[suiteName];
  if (!suiteTimings) {
    return { defaultSeconds: DEFAULT_FALLBACK_SECONDS, files: {} };
  }
  return normalizeTimingsInput(suiteTimings);
}

export function resolveSpecWeight(filePath, timings, fallbackSeconds) {
  const normalizedTimings = normalizeTimingsInput(timings);
  const fallback =
    typeof fallbackSeconds === "number" && Number.isFinite(fallbackSeconds) && fallbackSeconds >= 0
      ? fallbackSeconds
      : normalizedTimings.defaultSeconds;
  const normalized = normalizeSpecPath(filePath);
  const candidates = [normalized];
  if (normalized.startsWith("tooling/tests/")) {
    candidates.push(normalized.slice("tooling/tests/".length));
  } else {
    candidates.push(`tooling/tests/${normalized}`);
  }
  for (const candidate of candidates) {
    if (Object.hasOwn(normalizedTimings.files, candidate)) {
      return normalizedTimings.files[candidate];
    }
  }
  return fallback;
}

function groupBySpecFile(items) {
  const groups = new Map();
  for (const item of items) {
    let rawFile;
    let entries;
    if (typeof item === "string") {
      rawFile = item;
      entries = [];
    } else if (Array.isArray(item)) {
      if (typeof item[0] !== "string" || !item[0]) {
        throw new Error("Identity tuple must start with a non-empty spec file path");
      }
      rawFile = item[0];
      entries = [item];
    } else if (item && typeof item === "object" && typeof item.file === "string" && item.file) {
      rawFile = item.file;
      entries = Array.isArray(item.entries) ? item.entries : [];
    } else {
      throw new Error("Expected spec path, identity tuple, or { file, entries } group");
    }
    const file = normalizeSpecPath(rawFile);
    const existing = groups.get(file);
    if (existing) {
      existing.push(...entries);
    } else {
      groups.set(file, [...entries]);
    }
  }
  return [...groups.entries()].map(([file, entries]) => ({ file, entries }));
}

export function balanceE2eShards(items, shardCount, timings = {}) {
  const count = positiveShardCount.parse(shardCount);
  const normalizedTimings = normalizeTimingsInput(timings);
  const grouped = groupBySpecFile(items).map(({ file, entries }) => {
    const seconds = resolveSpecWeight(file, normalizedTimings, normalizedTimings.defaultSeconds);
    return {
      file,
      entries,
      weightCs: Math.round(seconds * 100),
    };
  });

  // Sort longest jobs first; break weight ties by ASCII file path for deterministic sharding.
  grouped.sort(
    (left, right) => right.weightCs - left.weightCs || compareAscii(left.file, right.file),
  );

  const shards = Array.from({ length: count }, (_, index) => ({
    index: index + 1,
    files: [],
    entries: [],
    totalCs: 0,
  }));

  for (const group of grouped) {
    let target = shards[0];
    for (let i = 1; i < shards.length; i++) {
      if (shards[i].totalCs < target.totalCs) {
        target = shards[i];
      }
    }
    target.files.push(group.file);
    target.entries.push(...group.entries);
    target.totalCs += group.weightCs;
  }

  return shards.map(({ index, files, entries, totalCs }) => ({
    index,
    files,
    entries,
    estimatedSeconds: Number((totalCs / 100).toFixed(2)),
  }));
}
