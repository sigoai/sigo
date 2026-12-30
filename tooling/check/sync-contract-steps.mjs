// Checks that the Service can serve every Workspace sync contract version it says it does, and that
// the published Desktop speaks one of them (ADR-0090). With this in `ci-ok`, a green commit can be
// deployed at once, whatever version the Desktop release of that day has.
import { z } from "zod";

import { diffSyncContracts } from "./sync-contract-diff.mjs";

const parsed = (schema, value) => z.fromJSONSchema(schema).safeParse(value).success;

/** Entries of `section` that differ in a way older clients cannot read or write. */
function brokenEntries(base, next, section) {
  const empty = { events: {}, collections: {}, mutations: {}, rpc: {}, queries: {} };
  return Object.keys(base[section] ?? {}).filter((name) => {
    const only = (contract) => ({
      ...empty,
      [section]: Object.hasOwn(contract[section] ?? {}, name)
        ? { [name]: contract[section][name] }
        : {},
    });
    return diffSyncContracts(only(base), only(next)).breaking.length > 0;
  });
}

function checkCollection(name, step, base, next, fail) {
  const { olderName = name, toOlder, examples } = step.collections[name];
  const older = base.collections[olderName];
  const newer = next.collections[name];
  if (!older) return fail(`names collection ${olderName}, which v${step.from} does not have`);
  if (!newer && olderName !== name)
    return fail(`turns collection ${name} into ${olderName}, but v${next.version} lacks ${name}`);
  for (const [index, row] of examples.entries()) {
    const at = `collection ${name}, example ${index}`;
    if (newer && !parsed(newer, row)) fail(`${at}: is no row of v${step.from + 1}`);
    const converted = toOlder(row);
    if (converted !== null && !parsed(older, converted))
      fail(`${at}: toOlder returns no row of v${step.from}`);
  }
  return undefined;
}

function checkMutation(name, step, older, next, fail) {
  if (!older) return fail(`names mutation ${name}, which v${step.from} does not have`);
  const { toNewer, resultToOlder, newerType = name, examples } = step.mutations[name];
  const newer = next.mutations[newerType];
  if (!newer) return fail(`turns mutation ${name} into ${newerType}, which v${next.version} lacks`);
  // An older client let a Guest write this offline, so the newer version has to take it.
  if (older.minimumRole === "guest" && newer.minimumRole !== "guest")
    fail(`turns mutation ${name}, open to Guests, into ${newerType}, which is not`);
  for (const [index, { payload, result }] of examples.entries()) {
    const at = `mutation ${name}, example ${index}`;
    if (!parsed(older.input, payload)) fail(`${at}: payload is no input of v${step.from}`);
    if (!parsed(newer.input, toNewer(payload)))
      fail(`${at}: toNewer returns no input of v${next.version}`);
    if (!parsed(newer.result, result)) fail(`${at}: result is no result of v${next.version}`);
    if (!parsed(older.result, resultToOlder(result)))
      fail(`${at}: resultToOlder returns no result of v${step.from}`);
  }
  return undefined;
}

function checkQuery(name, conversion, base, next, fail) {
  const older = base.queries?.[name];
  const newer = next.queries?.[name];
  if (!older || !newer) return fail(`cannot convert queries.${name} without both result schemas`);
  if (!conversion.examples?.length) return fail(`has no examples for queries.${name}`);
  for (const [index, result] of conversion.examples.entries()) {
    const at = `query ${name}, example ${index}`;
    if (!parsed(newer, result)) fail(`${at}: result is no result of v${next.version}`);
    if (!parsed(older, conversion.resultToOlder(result)))
      fail(`${at}: resultToOlder returns no result of v${base.version}`);
  }
}

function checkStep(step, base, next, problems) {
  const fail = (reason) => void problems.push(`The step from v${step.from} ${reason}.`);
  for (const section of ["events", "rpc"])
    for (const name of brokenEntries(base, next, section))
      problems.push(
        `v${next.version} breaks ${section}.${name}, which no step can convert. Change it additively.`,
      );
  // Collections are keyed by their newer name and mutations by their older one.
  const converted = {
    collections: Object.entries(step.collections).map(([name, { olderName }]) => olderName ?? name),
    mutations: Object.keys(step.mutations),
    queries: Object.keys(step.queries ?? {}),
  };
  for (const section of ["collections", "mutations", "queries"])
    for (const name of brokenEntries(base, next, section))
      if (!converted[section].includes(name)) fail(`does not convert ${section}.${name}`);
  for (const [name, conversion] of Object.entries(step.queries ?? {})) {
    // Before ADR-0125 query results were not exported.
    if (base.queries?.[name] || conversion.examples) checkQuery(name, conversion, base, next, fail);
  }
  for (const name of Object.keys(step.collections)) checkCollection(name, step, base, next, fail);
  for (const name of Object.keys(step.mutations))
    checkMutation(name, step, base.mutations[name], next, fail);
}

/**
 * @param {object} input
 * @param {number} input.version current contract version
 * @param {number} input.oldest oldest version the Service serves
 * @param {readonly object[]} input.steps `WORKSPACE_SYNC_STEPS`
 * @param {(version: number) => object} input.contractOf exported contract of a version
 * @param {{ version: string, contract: number }} input.desktop the newest Desktop release
 * @param {readonly { tag: string, contract: number }[]} [input.mobile] supported Mobile builds
 * @returns {string[]} one line for each problem
 */
export function checkSyncSteps({ version, oldest, steps, contractOf, desktop, mobile = [] }) {
  if (oldest > version) return [`The oldest served version v${oldest} is newer than v${version}.`];
  const problems = [];
  if (desktop.contract < oldest)
    problems.push(
      `Desktop ${desktop.version} speaks v${desktop.contract}, but the Service would only serve v${oldest} and newer.`,
    );
  for (const build of mobile) {
    if (build.contract < oldest)
      problems.push(
        `Mobile ${build.tag} speaks v${build.contract}, but the Service would only serve v${oldest} and newer.`,
      );
  }
  const expected = Array.from({ length: version - oldest }, (_, index) => oldest + index);
  const actual = steps.map(({ from }) => from);
  if (expected.join() !== actual.join())
    return [
      ...problems,
      `WORKSPACE_SYNC_STEPS must have one step from each of [${expected.join(", ")}], not [${actual.join(", ")}].`,
    ];
  for (const step of steps)
    checkStep(step, contractOf(step.from), contractOf(step.from + 1), problems);
  return problems;
}
