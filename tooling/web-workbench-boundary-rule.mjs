// web-workbench-boundary (ADR-0087 / SIGO-1063):
// Enforces browser Web workbench retirement in `apps/web/src`:
// - Forbids importing any retired workbench feature directory (`workbench`, `terminals`, `desktop`,
//   `conversations`, `host`, `files`, `inbox`) anywhere under `apps/web/src/` (zero allowlist).
// - Forbids any `window.desktopWorkbench` / `globalThis.desktopWorkbench` property access anywhere
//   under `apps/web/src/` (zero tolerance; embedded Desktop Web surfaces use `features/desktop-host/`).
// Unit tests live in tooling/tests/web-workbench-boundary.test.mjs.
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

const WEB_SRC_PREFIX = "apps/web/src/";
const FORBIDDEN_FEATURE_DIRS = new Set([
  "workbench",
  "terminals",
  "desktop",
  "conversations",
  "host",
  "files",
  "inbox",
]);

function repoPath(root, file) {
  return relative(root, file).split(sep).join("/");
}

function forbiddenFeatureDirOf(relPath) {
  if (!relPath.startsWith("apps/web/src/features/")) return null;
  const dir = relPath.slice("apps/web/src/features/".length).split("/")[0];
  return FORBIDDEN_FEATURE_DIRS.has(dir) ? dir : null;
}

/**
 * Return a violation message when any file under `apps/web/src/` imports from a retired
 * workbench directory (`workbench`, `terminals`, `desktop`, `conversations`, `host`, `files`, `inbox`),
 * or null when allowed.
 */
export function webWorkbenchImportReason(root, file, specifier) {
  if (typeof specifier !== "string" || specifier.length === 0) return null;
  const [dependency] = specifier.split("?");
  if (!dependency.startsWith(".") && !isAbsolute(dependency)) return null;
  const relSource = repoPath(root, file);
  if (!relSource.startsWith(WEB_SRC_PREFIX)) return null;

  const target = resolve(dirname(file), dependency);
  const relTarget = repoPath(root, target);
  const targetDir = forbiddenFeatureDirOf(relTarget);
  if (targetDir === null) return null;

  return `Importing from retired \`apps/web/src/features/${targetDir}\` is forbidden after browser Web workbench retirement (ADR-0087 / SIGO-1063). Use \`features/desktop-host/\`, \`features/environment/\`, or shared \`ui/\` modules instead.`;
}

/**
 * Return a violation message when any file under `apps/web/src/` accesses `.desktopWorkbench`
 * (`window.desktopWorkbench` / `globalThis.desktopWorkbench`), or null when allowed.
 */
export function webDesktopGlobalReason(root, file, propertyName) {
  if (propertyName !== "desktopWorkbench") return null;
  const relSource = repoPath(root, file);
  if (!relSource.startsWith(WEB_SRC_PREFIX)) return null;
  return "`desktopWorkbench` is retired and forbidden anywhere in `apps/web/src` (ADR-0087 / SIGO-1063). Use `features/desktop-host/` (`sigo.desktop_bridge.v1`) instead.";
}

function literalString(node) {
  if (!node) return undefined;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  return undefined;
}

const VITEST_MOCK_METHODS = new Set(["mock", "doMock", "importActual", "importMock", "unmock"]);

export const webWorkbenchBoundaryRule = {
  meta: { schema: [], messages: { boundary: "{{reason}}" } },
  create(context) {
    const relSource = repoPath(context.cwd, context.filename);
    if (!relSource.startsWith(WEB_SRC_PREFIX)) return {};

    function checkSpecifierNode(node) {
      const value = literalString(node);
      if (value === undefined) return;
      const reason = webWorkbenchImportReason(context.cwd, context.filename, value);
      if (reason) context.report({ node, messageId: "boundary", data: { reason } });
    }

    return {
      ImportDeclaration: (node) => checkSpecifierNode(node.source),
      ExportNamedDeclaration: (node) => checkSpecifierNode(node.source),
      ExportAllDeclaration: (node) => checkSpecifierNode(node.source),
      ImportExpression: (node) => checkSpecifierNode(node.source),
      TSImportType: (node) => checkSpecifierNode(node.source?.literal ?? node.argument?.literal),
      TSExternalModuleReference: (node) => checkSpecifierNode(node.expression),
      CallExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "require") {
          checkSpecifierNode(node.arguments[0]);
          return;
        }
        if (
          node.callee.type === "MemberExpression" &&
          !node.callee.computed &&
          node.callee.object.type === "Identifier" &&
          node.callee.object.name === "vi" &&
          node.callee.property.type === "Identifier" &&
          VITEST_MOCK_METHODS.has(node.callee.property.name)
        ) {
          checkSpecifierNode(node.arguments[0]);
        }
      },
      MemberExpression(node) {
        const property = !node.computed
          ? node.property.type === "Identifier"
            ? node.property.name
            : undefined
          : literalString(node.property);
        const reason = webDesktopGlobalReason(context.cwd, context.filename, property);
        if (reason) context.report({ node, messageId: "boundary", data: { reason } });
      },
    };
  },
};
