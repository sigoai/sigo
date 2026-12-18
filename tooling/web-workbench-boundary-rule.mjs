// web-workbench-boundary (ADR-0087 / SIGO-1067):
// Forbids importing apps/web/src/features/{workbench,terminals,desktop,conversations} from anywhere
// outside those four directories (both production and test files), with a tight pre-cutover allowlist
// strictly limited to terminal-only files scheduled for deletion at cutover (SIGO-1063/SIGO-1064).
// Also prevents direct `window.desktopWorkbench` reads outside `apps/web/src/features/host/host-bridge.ts`.
// Unit tests live in tooling/tests/web-workbench-boundary.test.mjs.
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

const WEB_SRC_PREFIX = "apps/web/src/";
const FORBIDDEN_FEATURE_DIRS = new Set(["workbench", "terminals", "desktop", "conversations"]);
const DESKTOP_GLOBAL_OWNER = "apps/web/src/features/host/host-bridge.ts";
const TEST_FILE = /(?:\.test\.|\.spec\.)[^/]+$/;

/**
 * Pre-cutover terminal-only directories scheduled for deletion/trimming at cutover (ADR-0087 section 8).
 * Retained non-terminal features (Group A) MUST NEVER appear here.
 */
export const PRE_CUTOVER_ALLOWLIST_PREFIXES = [
  "apps/web/src/features/files/",
  "apps/web/src/features/inbox/",
];

/**
 * Exact pre-cutover workbench shell / route / gallery files scheduled for deletion at cutover.
 * Retained non-terminal features (Group A) MUST NEVER appear here.
 */
export const PRE_CUTOVER_ALLOWLIST_FILES = new Set([
  "apps/web/src/features/computers/my-computers-page.tsx",
  "apps/web/src/routes/__root.tsx",
  "apps/web/src/routes/computers.$environmentId.tsx",
  "apps/web/src/routes/computers.$environmentId.terminals.$coreId.$terminalId.tsx",
  "apps/web/src/client.tsx",
  "apps/web/src/gallery/debug/canvas-transition.tsx",
  "apps/web/src/gallery/entries/chat-stream.tsx",
  "apps/web/src/gallery/entries/layout-panes.tsx",
]);

function repoPath(root, file) {
  return relative(root, file).split(sep).join("/");
}

function forbiddenFeatureDirOf(relPath) {
  if (!relPath.startsWith("apps/web/src/features/")) return null;
  const dir = relPath.slice("apps/web/src/features/".length).split("/")[0];
  return FORBIDDEN_FEATURE_DIRS.has(dir) ? dir : null;
}

function isAllowlistedPreCutover(relPath) {
  if (PRE_CUTOVER_ALLOWLIST_FILES.has(relPath)) return true;
  return PRE_CUTOVER_ALLOWLIST_PREFIXES.some((prefix) => relPath.startsWith(prefix));
}

/**
 * Return a violation message when a file outside `apps/web/src/features/{workbench,terminals,desktop,conversations}`
 * imports from one of those four directories (unless explicitly allowlisted pre-cutover), or null when allowed.
 */
export function webWorkbenchImportReason(root, file, specifier) {
  if (typeof specifier !== "string" || specifier.length === 0) return null;
  const [dependency] = specifier.split("?");
  if (!dependency.startsWith(".") && !isAbsolute(dependency)) return null;
  const relSource = repoPath(root, file);
  if (!relSource.startsWith(WEB_SRC_PREFIX)) return null;
  if (forbiddenFeatureDirOf(relSource) !== null) return null;
  if (isAllowlistedPreCutover(relSource)) return null;

  const target = resolve(dirname(file), dependency);
  const relTarget = repoPath(root, target);
  const targetDir = forbiddenFeatureDirOf(relTarget);
  if (targetDir === null) return null;

  return `Importing from \`apps/web/src/features/${targetDir}\` outside the workbench directories is forbidden (ADR-0087 / SIGO-1067). Use shared modules under features/{host,environment,keyboard,shell,preferences} or ui/lib instead.`;
}

/**
 * Return a violation message when a non-test web source file reads `window.desktopWorkbench` or
 * `globalThis.desktopWorkbench` outside `apps/web/src/features/host/host-bridge.ts`, or null when allowed.
 */
export function webDesktopGlobalReason(root, file, propertyName) {
  if (propertyName !== "desktopWorkbench") return null;
  const relSource = repoPath(root, file);
  if (!relSource.startsWith(WEB_SRC_PREFIX)) return null;
  if (relSource === DESKTOP_GLOBAL_OWNER || TEST_FILE.test(relSource)) return null;
  return "Read the Desktop bridge through `apps/web/src/features/host/host-bridge.ts` (`readDesktopBridge` / `useDesktopBridge`), never `window.desktopWorkbench` directly (ADR-0087 / SIGO-1067).";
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
