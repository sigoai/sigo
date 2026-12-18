import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const tiers = new Set(["apps", "contexts", "packages", "tooling"]);
const allowedTiers = {
  apps: new Set(["apps", "contexts", "packages"]),
  contexts: new Set(["contexts", "packages"]),
  packages: new Set(["packages"]),
  tooling: tiers,
};

function memberOf(root, file) {
  const [tier, name] = relative(root, file).split(sep);
  if (!tiers.has(tier) || !name) return null;
  const path = resolve(root, tier, name);
  return existsSync(resolve(path, "package.json")) ? { tier, name, path } : null;
}

function readManifest(path) {
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
}

function findPackage(root, name) {
  for (const tier of tiers) {
    const manifest = readManifest(resolve(root, tier, name, "package.json"));
    if (manifest?.name === `@sigo/${name}`) return { tier, manifest };
  }
  // A few packages are named apart from their directory (e.g. `@sigo/relay-worker` in apps/relay).
  for (const tier of tiers) {
    const directory = resolve(root, tier);
    if (!existsSync(directory)) continue;
    for (const entry of readdirSync(directory)) {
      const manifest = readManifest(resolve(directory, entry, "package.json"));
      if (manifest?.name === `@sigo/${name}`) return { tier, manifest };
    }
  }
  return null;
}

const stateTestEntry =
  /(?:\.test\.[^/]+$|\.spec\.[^/]+$|(?:^|\/)(?:test|testing)(?:\/|$)|(?:^|\/)vitest\.config\.|^tooling\/state-test-setup\.ts$)/;

const e2eSpecFile = /^tooling\/tests\/[^/]+\.spec\.ts$/;

function isForbiddenSpecServerImport(root, file, specifier) {
  if (
    specifier === "#test-fixtures/access-server" ||
    /^@sigo\/[^/]+\/server(?:\/|$)/.test(specifier)
  ) {
    return true;
  }
  if (specifier.startsWith(".") || isAbsolute(specifier)) {
    const target = resolve(dirname(file), specifier);
    const relTarget = relative(root, target).split(sep).join("/");
    if (/^contexts\/[^/]+\/src\/server(?:\.ts|\/|$)/.test(relTarget)) {
      return true;
    }
  }
  return false;
}

/**
 * Block Playwright E2E specs (`tooling/tests/*.spec.ts`) from directly importing context server
 * modules so specs remain black-box runnable against the Rust executable (ADR-0072 / SIGO-829).
 */
export function checkSpecServerImportBoundary(root, file, specifier) {
  const relFile = relative(root, file).split(sep).join("/");
  if (!e2eSpecFile.test(relFile)) return null;
  const [dependency] = specifier.split("?");
  if (isForbiddenSpecServerImport(root, file, dependency)) {
    return "E2E specs must not import context server modules directly; drive the daemon through public CLI or protocol test helpers (ADR-0072 / SIGO-829).";
  }
  return null;
}

export function checkBoundary(root, file, specifier) {
  const [dependency] = specifier.split("?");
  const specViolation = checkSpecServerImportBoundary(root, file, dependency);
  if (specViolation) return specViolation;
  if (dependency === "@sigo/state/testing") {
    const path = relative(root, file).split(sep).join("/");
    return stateTestEntry.test(path)
      ? null
      : "The state testing entry is only for tests and their setup.";
  }
  const source = memberOf(root, file);
  if (!source) return null;
  const localPath = relative(source.path, file).split(sep).join("/");
  const headless = source.tier === "contexts" && localPath.startsWith("src/headless/");
  const shell = source.tier === "apps" && clientApps.has(source.name);
  const stateSource = source.tier === "packages" && source.name === "state";
  const stateReact =
    stateSource &&
    /^(?:src\/(?:react|query-[^/]+|testing)\.ts|src\/[^/]+\.test\.tsx?)$/.test(localPath);
  const reactFree = !headless && !shell && !stateReact && source.tier !== "tooling";
  const server =
    (source.tier === "apps" && serverApps.has(source.name)) ||
    (source.tier === "contexts" && !headless && !/^src\/client(?:\/|\.ts$)/.test(localPath));
  if (
    server &&
    (reactLibraries.test(specifier) ||
      clientState.test(specifier) ||
      /@sigo\/[^/]+\/headless(?:\?|$)/.test(specifier))
  ) {
    return "Server and Desktop main code cannot depend on client state or headless entries.";
  }
  // ADR-0087 sections 2 & 10: NSH Desktop TSX shell imports only @sigo/{keymap,commands,design-tokens} among workspace packages
  // and never imports generated protocol types or client-state runtimes.
  if (
    source.tier === "apps" &&
    source.name === "desktop" &&
    (clientState.test(specifier) || /\/gen(?:\/|$)/.test(specifier))
  ) {
    return "NSH Desktop TSX shell cannot depend on client state runtimes or generated protocol types (ADR-0087 section 10).";
  }
  if (reactFree && reactState.test(specifier)) {
    return "React dependencies belong in a client app or a context's headless layer.";
  }
  if (
    (headless || stateReact) &&
    /^(?:react-dom|react-native|@types\/react-dom)(?:\/|$)/.test(specifier)
  ) {
    return "Shared React bindings must stay free of DOM and React Native imports.";
  }

  // ADR-0031 & ADR-0032: quarantine Pi engine packages, Chord, and subscription CLI SDKs inside @sigo/pi-brain-adapter.
  if (
    !(source.tier === "packages" && source.name === "pi-brain-adapter") &&
    quarantinedBrainSdks.test(specifier)
  ) {
    return "Pi engine packages, Chord, and subscription CLI SDKs may only be imported inside @sigo/pi-brain-adapter (ADR-0031).";
  }
  // ADR-0059: keep TanStack DB inside the shared client and the Workspace React binding.
  if (
    quarantinedSyncDb.test(specifier) &&
    !(source.tier === "contexts" && source.name === "workspaces") &&
    !(
      source.tier === "packages" &&
      source.name === "sync-client" &&
      specifier !== "@tanstack/react-db"
    )
  ) {
    return "TanStack DB may only be imported inside the shared sync client and its Workspace bindings (ADR-0059).";
  }
  // ADR-0060: quarantine Yjs, y-partyserver, and collaboration wire primitives inside @sigo/collab.
  if (
    !(source.tier === "packages" && source.name === "collab") &&
    quarantinedCollab.test(specifier)
  ) {
    return "Yjs and y-partyserver may only be imported inside @sigo/collab and accessed through the collaboration module (ADR-0060).";
  }

  if (specifier.startsWith(".") || isAbsolute(specifier)) {
    const target = resolve(dirname(file), specifier);
    const relTarget = relative(root, target).split(sep).join("/");
    if (
      relative(source.path, target).startsWith("..") &&
      !(localPath.startsWith("scripts/") && relTarget.startsWith("tooling/ghostty/"))
    ) {
      return "Use the destination package's declared export for cross-package imports.";
    }
    if (
      stateSource &&
      reactFree &&
      /^src\/(?:react|query-[^/]+|testing)\.ts$/.test(
        relative(source.path, target).split(sep).join("/"),
      )
    ) {
      return "The state core must stay independent of its React and testing entries.";
    }
    if (
      reactFree &&
      source.tier === "contexts" &&
      relative(source.path, target).startsWith(`src${sep}headless${sep}`)
    ) {
      return "React-free code cannot depend on its context's headless layer.";
    }
    return null;
  }
  // Vite asset suffixes (`?url`, `?worker`, etc.) are not part of export paths.
  const match = /^@sigo\/([^/?]+)(\/[^?]*)?(?:\?.*)?$/.exec(specifier);
  if (!match) return null;
  const [, name, entry] = match;
  const destination = findPackage(root, name);
  if (!destination || !allowedTiers[source.tier].has(destination.tier)) {
    return "This dependency crosses a forbidden workspace boundary.";
  }
  if (!Object.hasOwn(destination.manifest.exports ?? {}, entry ? `.${entry}` : ".")) {
    return "Use a declared package export.";
  }
  // ADR-0031: zero horizontal imports among the five Environment Bot contexts; Host daemon is the sole composition root.
  if (
    source.tier === "contexts" &&
    botEnvironmentContexts.has(source.name) &&
    destination.tier === "contexts" &&
    botEnvironmentContexts.has(name) &&
    name !== source.name
  ) {
    return "Environment Bot contexts must not import one another; declare narrow ports and wire them in the Host daemon composition root (ADR-0031).";
  }
  // ADR-0031: @sigo/cloud-environments depends unidirectionally only on @sigo/accounts/contract, @sigo/relay/contract, and foundation packages.
  if (
    source.tier === "contexts" &&
    source.name === "cloud-environments" &&
    destination.tier === "contexts" &&
    name !== "cloud-environments" &&
    !cloudEnvironmentAllowedContexts.has(specifier)
  ) {
    return "@sigo/cloud-environments may only depend on @sigo/accounts/contract, @sigo/relay/contract, and foundation packages (ADR-0031).";
  }
  // ADR-0038: nothing in contexts/* depends back on @sigo/files.
  if (
    source.tier === "contexts" &&
    source.name !== "files" &&
    destination.tier === "contexts" &&
    name === "files"
  ) {
    return "Other contexts must not depend on @sigo/files; only client shells and Host daemon may import it (ADR-0038).";
  }
  // ADR-0038: inside @sigo/files, only the server layer may import @sigo/environment/server (shared hardened Git runner & CoreMachineTarget port).
  if (
    source.tier === "contexts" &&
    source.name === "files" &&
    specifier === "@sigo/environment/server"
  ) {
    const rel = relative(source.path, file);
    const isServerFile =
      rel === join("src", "server.ts") ||
      rel.startsWith(`src${sep}server${sep}`) ||
      rel.endsWith(".server.test.ts") ||
      rel === join("src", "server.test.ts");
    if (!isServerFile) {
      return "Only @sigo/files/server may import @sigo/environment/server (ADR-0038).";
    }
  }
  // ADR-0069: enforce the Workspace context DAG (workspaces <- tasks <- documents).
  if (
    source.tier === "contexts" &&
    destination.tier === "contexts" &&
    workspaceContextRank.has(source.name) &&
    workspaceContextRank.has(name) &&
    workspaceContextRank.get(name) > workspaceContextRank.get(source.name)
  ) {
    return "Workspace contexts must follow the DAG: workspaces <- tasks <- documents (ADR-0069).";
  }
  // ADR-0031: enforce the Bot foundation package DAG (sqlite-store <- decision-protocol <- bot-tooling <- pi-brain-adapter).
  if (
    source.tier === "packages" &&
    destination.tier === "packages" &&
    botFoundationRank.has(source.name) &&
    botFoundationRank.has(name) &&
    botFoundationRank.get(name) >= botFoundationRank.get(source.name)
  ) {
    return "Bot foundation packages must follow the DAG: sqlite-store <- decision-protocol <- bot-tooling <- pi-brain-adapter (ADR-0031).";
  }
  if (
    source.tier === "apps" &&
    ["web", "mobile"].includes(source.name) &&
    (entry === "/server" || entry === "/room" || specifier === "@sigo/pi-brain-adapter")
  ) {
    return "Client code may import the contract entry, not the server entry.";
  }
  // ADR-0087 sections 2 & 10: NSH Desktop TSX shell imports only @sigo/{keymap,commands,design-tokens} among workspace packages.
  if (source.tier === "apps" && source.name === "desktop" && !nshDesktopAllowedPackages.has(name)) {
    return "NSH Desktop TSX shell may only import @sigo/{keymap,commands,design-tokens} among workspace packages (ADR-0087 section 10).";
  }
  // One Environment service per computer (ADR-0014, ADR-0072): the Electron desktop process holds no Environment state; the Environment service runs only in the Rust Host daemon.
  if (
    source.tier === "apps" &&
    source.name === "desktop-electron" &&
    environmentServices.has(specifier)
  ) {
    return "The desktop main process is a Host daemon client; environment services live in the Host daemon.";
  }
  if (
    source.tier === "apps" &&
    source.name === "desktop-electron" &&
    deviceClients.has(specifier)
  ) {
    return "The desktop renderer opens other computers with the web relay client; the main process holds no device key or relay connection.";
  }
  return null;
}

const clientApps = new Set(["web", "mobile"]);
const serverApps = new Set(["desktop-electron", "server", "relay", "self-host", "turbo-cache"]);
const nshDesktopAllowedPackages = new Set(["keymap", "commands", "design-tokens"]);
const reactLibraries =
  /^(?:react(?:-dom|-native)?|@types\/react(?:-dom)?|@tanstack\/(?:react-query|query-core|react-db))(?:\/|$)/;
const clientState = /^(?:zustand|@sigo\/state)(?:\/|$)/;
const quarantinedSyncDb = /^@tanstack\/(?:react-)?db(?:\/|$)/;
const quarantinedCollab =
  /^(?:yjs|y-partyserver|y-protocols|y-prosemirror|@tiptap\/y-tiptap)(?:\/|$)/;
const reactState = {
  test(specifier) {
    return (
      reactLibraries.test(specifier) ||
      specifier === "@sigo/state/react" ||
      (/^zustand(?:\/|$)/.test(specifier) && !/^zustand\/vanilla(?:\/|$)/.test(specifier))
    );
  },
};

/** Quarantined brain runtime & subscription CLI SDK packages allowed only inside @sigo/pi-brain-adapter (ADR-0031, ADR-0032). */
const quarantinedBrainSdks =
  /^(?:@earendil-works\/(?:pi-[^/]+|chord)|@anthropic-ai\/(?:claude-agent-sdk|claude-code)|@openai\/codex(?:-sdk)?|@agentclientprotocol\/[^/]+)(?:\/|$)/;

/** The five Environment Bot contexts that must have zero horizontal sibling imports (ADR-0031). */
const botEnvironmentContexts = new Set([
  "bots",
  "skills",
  "routines",
  "connectors",
  "model-access",
]);

/** Allowed context imports for @sigo/cloud-environments (ADR-0031). */
const cloudEnvironmentAllowedContexts = new Set([
  "@sigo/accounts/contract",
  "@sigo/relay/contract",
]);

/** Dependency rank for Workspace contexts (lower rank may not import higher rank; ADR-0069). */
const workspaceContextRank = new Map([
  ["workspaces", 0],
  ["tasks", 1],
  ["documents", 2],
]);

/** Dependency rank for the four Bot foundation packages (lower rank may not import higher rank). */
const botFoundationRank = new Map([
  ["sqlite-store", 0],
  ["decision-protocol", 1],
  ["bot-tooling", 2],
  ["pi-brain-adapter", 3],
]);

/** Environment server entrypoints: Desktop is a pure client of the Rust Host daemon and may not import them. */
const environmentServices = new Set([
  "@sigo/environment/server",
  "@sigo/terminals/server",
  "@sigo/notifications/server",
  "@sigo/layout/server",
  "@sigo/files/server",
  "@sigo/bots/server",
  "@sigo/skills/server",
  "@sigo/routines/server",
  "@sigo/connectors/server",
  "@sigo/model-access/server",
  "@sigo/pi-brain-adapter",
]);

/**
 * Device-side Access and Relay clients: in desktop, these live only in the renderer process (reusing Web's Relay client, SIGO-167);
 * the main process holds no device key and opens no Relay connection.
 */
const deviceClients = new Set(["@sigo/relay/client", "@sigo/access/client"]);

export const boundaryRule = {
  meta: { schema: [], messages: { boundary: "{{reason}}" } },
  create(context) {
    function check(node) {
      if (typeof node?.value !== "string") return;
      const reason = checkBoundary(context.cwd, context.filename, node.value);
      if (reason) context.report({ node, messageId: "boundary", data: { reason } });
    }
    return {
      ImportDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
      TSImportType: (node) => check(node.source?.literal ?? node.argument?.literal),
      TSExternalModuleReference: (node) => check(node.expression),
      CallExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "require") {
          check(node.arguments[0]);
        }
      },
    };
  },
};
