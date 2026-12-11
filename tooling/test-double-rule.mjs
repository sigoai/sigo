// no-test-doubles (ADR-0057): production code never assembles a scripted model or reads a
// test-only switch, so a passing test means the production path really answers. Scripted models
// (the faux brain provider, scripted Bot responders) live only in test support: `testing/`
// directories, `*.test-support.*` files, and test directories. Unit tests live in
// tooling/tests/test-double-rule.test.mjs.
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

/** Paths that are test code or test support, relative to the repository root. */
const testPath =
  /(?:\.test\.[^/]+$|\.spec\.[^/]+$|\.test-support\.[^/]+$|(?:^|\/)(?:test|tests|testing)(?:\/|$)|(?:^|\/)vitest\.config\.)/;

/** Runtime code shipped to people: apps, contexts, and packages, except tests and dev scripts. */
function isProduction(path) {
  return (
    /^(?:apps|contexts|packages)\//.test(path) &&
    !/(?:^|\/)scripts\//.test(path) &&
    !testPath.test(path)
  );
}

function repoPath(root, file) {
  return relative(root, file).split(sep).join("/");
}

/** Package entries and SDK modules that only hold scripted models. */
const scriptedModules =
  /^(?:@sigo\/[^/]+\/testing|@earendil-works\/pi-ai\/providers\/faux)(?:\/|$)/;

/** Scripted model factories and switches that only tests may name. */
const testOnlyNames = new Set([
  "createFauxBrainProvider",
  "registerFauxProvider",
  "createScriptedBotResponder",
  "createDefaultBotResponder",
  "createRoutineAwareBotResponder",
  "createConnectorAwareBotResponder",
  "botBrainProvider",
  "explicitTestProvider",
  "hasLiveCliSubprocess",
  "sendWithoutModel",
]);

/** Return why `file` may not import `specifier`, or null when the import is allowed. */
export function testDoubleImportReason(root, file, specifier) {
  const path = repoPath(root, file);
  if (!isProduction(path)) return null;
  const [dependency] = specifier.split("?");
  if (scriptedModules.test(dependency)) {
    return "Scripted models are test support; production code must not import them (ADR-0057).";
  }
  if (dependency.startsWith(".") || isAbsolute(dependency)) {
    const target = repoPath(root, resolve(dirname(file), dependency));
    if (testPath.test(target)) {
      return "Production code must not import test support (ADR-0057).";
    }
  }
  return null;
}

/** Return why `file` may not name `name`, or null when the name is allowed there. */
export function testSwitchReason(root, file, name) {
  if (!testOnlyNames.has(name)) return null;
  if (!isProduction(repoPath(root, file))) return null;
  return `\`${name}\` is a scripted model or test-only switch; production code must not use it (ADR-0057).`;
}

const importSpecifierTypes = new Set([
  "ImportSpecifier",
  "ImportDefaultSpecifier",
  "ImportNamespaceSpecifier",
  "ExportSpecifier",
]);

export const noTestDoublesRule = {
  meta: { schema: [], messages: { testDouble: "{{reason}}" } },
  create(context) {
    function checkSource(node) {
      if (typeof node?.value !== "string") return;
      const reason = testDoubleImportReason(context.cwd, context.filename, node.value);
      if (reason) context.report({ node, messageId: "testDouble", data: { reason } });
    }
    return {
      ImportDeclaration: (node) => checkSource(node.source),
      ExportNamedDeclaration: (node) => checkSource(node.source),
      ExportAllDeclaration: (node) => checkSource(node.source),
      ImportExpression: (node) => checkSource(node.source),
      Identifier(node) {
        // The import statement itself is reported through its source.
        if (importSpecifierTypes.has(node.parent?.type)) return;
        const reason = testSwitchReason(context.cwd, context.filename, node.name);
        if (reason) context.report({ node, messageId: "testDouble", data: { reason } });
      },
    };
  },
};
