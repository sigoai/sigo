import { dirname } from "node:path/posix";
import process from "node:process";

import { artifactTestFiles } from "./artifact-test-files.ts";
import { ciBaseRef, isDocsOnly } from "./ci-diff.mjs";
import { git } from "./git.mjs";
import {
  isCheckOnlyRustInput,
  isExternalRustInput,
  isRustInput,
  rustAffectedAt,
} from "./rust-affected.mjs";

const WORKSPACE_MANIFEST = /^(?:apps|contexts|packages|tooling)\/[^/]+\/package\.json$/;
const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];
const WEB_PROCESSES = ["@sigo/web", "@sigo/server", "@sigo/relay-worker", "@sigo/self-host"];

const SHARED_INPUT =
  /^(?:\.github\/|patches\/|tooling\/check\/|tooling\/typescript-config\/|tooling\/(?:state-test-setup|boundaries|oxlint-plugin-sigo)\.|(?:package\.json|pnpm-(?:lock|workspace)\.yaml|turbo\.json|tsconfig\.json|vitest\.config\.ts|\.nvmrc|\.oxfmtrc\.json|\.oxlintrc\.json)$)/;
const DESIGN_INPUT =
  /^docs\/(?:design|design-system)\/|^tooling\/tests\/(?:playwright-)?gallery[.-]/;
const CLI_BINARY_TOOLING_INPUT =
  /^tooling\/tests\/(?:sigo-cli|cli-doctor|cli-agent|cli-workspace|daemon-service|token-login|host-daemon-fixture)\.|^tooling\/check\/(?:rust-(?:bin-cache|size-budget)|measure-(?:cli-(?:startup|completion)|daemon-(?:startup|memory)))\./;
// Playwright partitions tests by tag. Specs and helpers can be loaded in multiple projects.
const TEST_INPUT = /^tooling\/tests\//;
const BROWSER_INPUT = /^tooling\/tests\/(?!.*\.test\.)/;
const WEB_CHANNEL_BROWSER_INPUT =
  /^apps\/web\/(?:test\/|vitest\.browser\.config\.ts$|src\/features\/environment\/channel[.-]|src\/features\/inbox\/secure-inbox\.)/;
const CORE_INPUT = /^(?:apps\/relay\/|apps\/web\/src\/features\/workbench\/)/;
const SEND_TO_TERMINAL = "apps/web/src/features/files/files-send-to-terminal.ts";
const CORE_PACKAGES = [
  "@sigo/access",
  "@sigo/keymap",
  "@sigo/layout",
  "@sigo/daemon-protocol",
  "@sigo/environment",
  "@sigo/terminals",
  "@sigo/relay",
  "@sigo/terminal-renderer",
  "@sigo/terminal-view",
  "@sigo/terminal-vt",
];

// Desktop embeds Web assets and talks to the Rust Host daemon over its local Unix socket.
const DESKTOP_INPUTS = [
  /^apps\/desktop(?:-electron)?\//,
  /^apps\/web\/(?:package\.json$|vite\.config\.|src\/vite-env\.d\.ts$)/,
  /^apps\/web\/src\/features\/(?:desktop\/|(?:devices|settings)\/desktop-|settings\/clipboard-settings\.)/,
  /^apps\/web\/src\/features\/workbench\/(?:local-vt\/|(?:core-link|desktop-shortcuts|shortcuts|(?:user-|use-)?terminal-clipboard|use-terminal-(?:connection|keyboard-access))\.)/,
  /^contexts\/access\/src\/infrastructure\/local-owner\./,
  /^contexts\/environment\/src\/(?:contract\.|environment-stream-contract\.|server\.|infrastructure\/(?:core-|local-core-))/,
  /^contexts\/terminals\/src\/(?:contract\.|image-paste-contract\.|mount-uplink\.|records\/)/,
  /^packages\/(?:commands|daemon-protocol|keymap)\//,
  /^packages\/terminal-view\/src\/(?:input\/|pointer\/(?:context-menu|controller)\.|view(?:-api|-input)?\.)/,
  /^tooling\/test-fixtures\//,
];

// `packages` and `crates` select a check when the named member or anything it depends on changes.
const CHECKS = {
  static: { prerequisites: [] },
  types: { prerequisites: [] },
  rust: {
    prerequisites: ["rustfmt", "clippy"],
    packages: ["@sigo/terminal-renderer"],
    anyCrate: true,
    matches: (file) => isRustInput(file),
  },
  test: { prerequisites: ["turbo:test:ordinary"] },
  "test-discovery": { prerequisites: ["static:prepare"] },
  "test-web": { prerequisites: ["turbo:build --filter=@sigo/web^..."], packages: ["@sigo/web"] },
  "test-integration": {
    prerequisites: ["turbo:test:integration"],
    matches: (file) => artifactTestFiles.includes(file),
    packages: [
      ...WEB_PROCESSES,
      "@sigo/turbo-cache",
      "@sigo/desktop-electron",
      "@sigo/desktop",
      "@sigo/dev",
    ],
  },
  "sigo-bin": {
    prerequisites: ["rust:release-binary"],
    requiredBy: ["cli-binary", "e2e", "e2e-real-core", "desktop"],
  },
  "cli-binary": {
    prerequisites: ["sigo-bin", "build:test", "herdr-core"],
    crates: ["sigo"],
    matches: (file) =>
      CLI_BINARY_TOOLING_INPUT.test(file) || file === "tooling/tests/cli-attach-pty.py",
  },
  "mobile-bundle": {
    prerequisites: ["turbo:build --filter=@sigo/mobile^..."],
    packages: ["@sigo/mobile"],
  },
  "test-browser": {
    prerequisites: ["turbo:terminal-browser-build", "playwright:chromium", "playwright:webkit"],
    crates: ["sigo-terminal-renderer"],
    matches: (file) => WEB_CHANNEL_BROWSER_INPUT.test(file),
    packages: [
      "@sigo/relay",
      "@sigo/secure-channel",
      "@sigo/terminal-renderer",
      "@sigo/terminal-view",
      "@sigo/terminal-vt",
    ],
  },
  "gallery-linux": {
    prerequisites: [
      "turbo:build --filter=@sigo/web^... --filter=@sigo/bots...",
      "playwright:chromium",
    ],
    packages: ["@sigo/web", "@sigo/design-harness"],
    matches: (file) => DESIGN_INPUT.test(file),
  },
  e2e: {
    prerequisites: ["sigo-bin", "build:test", "playwright:chromium"],
    packages: [...WEB_PROCESSES, "@sigo/test-fixtures"],
    matches: (file) => BROWSER_INPUT.test(file) && !DESIGN_INPUT.test(file),
  },
  "renderer-gpu": {
    prerequisites: ["@sigo/terminal-renderer#build", "playwright:chromium", "playwright:webkit"],
    packages: ["@sigo/terminal-renderer"],
    crates: ["sigo-terminal-renderer"],
    releaseRisk: true,
  },
  "e2e-real-core": {
    prerequisites: ["sigo-bin", "build:test", "playwright:chromium", "herdr-core"],
    packages: [...CORE_PACKAGES, "@sigo/test-fixtures"],
    crates: ["sigo", "sigo-terminal-renderer"],
    matches: (file) =>
      CORE_INPUT.test(file) ||
      file === SEND_TO_TERMINAL ||
      (BROWSER_INPUT.test(file) && !DESIGN_INPUT.test(file)),
    releaseRisk: true,
  },
  desktop: {
    prerequisites: ["sigo-bin", "build:test", "playwright:chromium", "electron", "herdr-core"],
    crates: ["sigo"],
    matches: (file) =>
      DESKTOP_INPUTS.some((input) => input.test(file)) ||
      (BROWSER_INPUT.test(file) && !DESIGN_INPUT.test(file)),
    releaseRisk: true,
  },
};

function workspaceGraph(cwd, commit) {
  const packages = new Map();
  const directories = new Map();
  const manifests = git(cwd, ["ls-tree", "-r", "--name-only", "-z", commit])
    .split("\0")
    .filter((path) => WORKSPACE_MANIFEST.test(path));
  for (const path of manifests) {
    const manifest = JSON.parse(git(cwd, ["show", `${commit}:${path}`]));
    const { name } = manifest;
    if (typeof name !== "string" || packages.has(name)) {
      throw new Error(`Invalid or duplicate workspace name in ${path}`);
    }
    const dependencies = DEPENDENCY_FIELDS.flatMap((field) =>
      Object.entries(manifest[field] ?? {})
        .filter(([, version]) => version.startsWith("workspace:"))
        .map(([dependency]) => dependency),
    );
    packages.set(name, dependencies);
    directories.set(dirname(path), name);
  }

  const consumers = new Map([...packages.keys()].map((name) => [name, new Set()]));
  for (const [name, dependencies] of packages) {
    for (const dependency of dependencies) {
      const dependents = consumers.get(dependency);
      if (!dependents) throw new Error(`Unresolved workspace dependency ${dependency} in ${name}`);
      dependents.add(name);
    }
  }
  return { directories, consumers };
}

function affectedPackages(files, graphs) {
  const affected = new Map();
  for (const { directories, consumers } of graphs) {
    for (const file of files) {
      const owner = directories.get(file.split("/").slice(0, 2).join("/"));
      if (!owner) continue;
      const reachable = new Set([owner]);
      for (const name of reachable) {
        if (!affected.has(name)) affected.set(name, new Set());
        affected.get(name).add(file);
        for (const consumer of consumers.get(name)) reachable.add(consumer);
      }
    }
  }
  return Object.fromEntries(
    [...affected.keys()]
      .sort((a, b) => a.localeCompare(b))
      .map((name) => [name, [...affected.get(name)].sort((a, b) => a.localeCompare(b))]),
  );
}

function describePlan({
  base,
  candidate,
  files,
  affected = {},
  rustReasons = {},
  fallbackReasons = [],
}) {
  const docsOnly = files !== null && isDocsOnly(files);
  const selected = new Map();
  const releaseRisk = [];
  for (const [id, check] of Object.entries(CHECKS)) {
    const {
      prerequisites,
      packages,
      crates,
      anyCrate,
      matches,
      requiredBy,
      releaseRisk: risk,
    } = check;
    if (requiredBy) continue;
    const reasons = new Set(fallbackReasons);
    if (fallbackReasons.length === 0) {
      if (id === "static" || (!docsOnly && !packages && !crates && !anyCrate && !matches)) {
        for (const file of files) reasons.add(file);
      }
      for (const name of packages ?? []) {
        for (const file of affected[name] ?? []) reasons.add(file);
      }
      if (anyCrate) {
        for (const file of Object.values(rustReasons).flat()) reasons.add(file);
      }
      // These checks run a compiled crate, so inputs of the Rust checks alone do not select them.
      for (const name of crates ?? []) {
        for (const file of rustReasons[name] ?? []) {
          if (!isCheckOnlyRustInput(file)) reasons.add(file);
        }
      }
      if (matches) {
        for (const file of files.filter(matches)) reasons.add(file);
      }
      if (reasons.size === 0 && id === "static") reasons.add("No changed paths");
      if (reasons.size === 0) continue;
    }
    selected.set(id, {
      prerequisites: docsOnly ? [] : prerequisites,
      reasons: [...reasons].sort((a, b) => a.localeCompare(b)),
    });
    if (risk) releaseRisk.push(id);
  }
  for (const [id, { prerequisites, requiredBy }] of Object.entries(CHECKS)) {
    if (!requiredBy) continue;
    const consumers = requiredBy.filter((consumer) => selected.has(consumer));
    if (consumers.length === 0) continue;
    const reasons = new Set(
      fallbackReasons.length > 0
        ? fallbackReasons
        : consumers.flatMap((consumer) => selected.get(consumer).reasons),
    );
    selected.set(id, {
      prerequisites: docsOnly ? [] : prerequisites,
      reasons: [...reasons].sort((a, b) => a.localeCompare(b)),
    });
  }
  const checks = {};
  for (const id of Object.keys(CHECKS)) {
    if (selected.has(id)) checks[id] = selected.get(id);
  }
  return {
    base,
    candidate,
    files,
    docsOnly,
    jobs: Object.keys(checks),
    checks,
    affectedPackages: affected,
    fallbackReasons,
    releaseRisk,
  };
}

/** Compare exact commit trees. Release callers supply the current production baseline as base. */
export function planVerification({ cwd = process.cwd(), base, candidate }) {
  const candidateCommit = git(cwd, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${candidate}^{commit}`,
  ]);
  let baseCommit = null;
  let files;
  try {
    if (!base) throw new Error("No baseline supplied");
    baseCommit = git(cwd, ["rev-parse", "--verify", "--end-of-options", `${base}^{commit}`]);
    files = git(cwd, [
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      baseCommit,
      candidateCommit,
      "--",
    ])
      .split("\0")
      .filter(Boolean);
  } catch {
    return describePlan({
      base: baseCommit,
      candidate: candidateCommit,
      files: null,
      fallbackReasons: ["Diff unavailable"],
    });
  }

  const range = { base: baseCommit, candidate: candidateCommit, files };
  if (files.length === 0 || isDocsOnly(files)) return describePlan(range);

  const shared = files.filter((file) => SHARED_INPUT.test(file));
  if (shared.length > 0) {
    return describePlan({
      ...range,
      fallbackReasons: shared.map((file) => `Shared input: ${file}`),
    });
  }

  let graphs;
  try {
    graphs = [workspaceGraph(cwd, baseCommit), workspaceGraph(cwd, candidateCommit)];
  } catch (error) {
    return describePlan({
      ...range,
      fallbackReasons: [`Incomplete workspace graph: ${error.message}`],
    });
  }
  let rustReasons;
  try {
    rustReasons = rustAffectedAt({ cwd, commit: candidateCommit, files }).reasons;
  } catch (error) {
    return describePlan({
      ...range,
      fallbackReasons: [`Incomplete crate graph: ${error.message}`],
    });
  }
  // Other code also reads the external Rust inputs, so they need an owner of their own.
  const rustOnly = new Set(
    Object.values(rustReasons)
      .flat()
      .filter((file) => !isExternalRustInput(file)),
  );
  const unknown = files.filter(
    (file) =>
      !isDocsOnly([file]) &&
      !DESIGN_INPUT.test(file) &&
      !rustOnly.has(file) &&
      (!isExternalRustInput(file) || /^(?:proto\/|herdr\.lock\.toml$)/.test(file)) &&
      !TEST_INPUT.test(file) &&
      graphs.every(({ directories }) => !directories.has(file.split("/").slice(0, 2).join("/"))),
  );
  const affected = affectedPackages(files, graphs);
  return describePlan({
    ...range,
    affected,
    rustReasons,
    fallbackReasons: unknown.map((file) => `Unknown input: ${file}`),
  });
}

/** Resolve the event range used by both shadow reporting and incremental execution. */
export function planRunVerification({ event, before, candidate = "HEAD", cwd = process.cwd() }) {
  const base =
    event === "schedule" || event === "workflow_dispatch"
      ? `${candidate}^1`
      : ciBaseRef(event, before, candidate);
  const selection = planVerification({ cwd, base, candidate });
  if (event !== "push" || !base || selection.base !== null) return selection;
  try {
    git(cwd, ["fetch", "--no-tags", "--depth=1", "origin", base]);
  } catch {
    return selection;
  }
  return planVerification({ cwd, base, candidate });
}
