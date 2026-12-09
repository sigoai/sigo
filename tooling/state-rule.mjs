import { relative, sep } from "node:path";

const queryPackages = new Set(["@tanstack/react-query", "@tanstack/query-core"]);
const storePackages = new Set([
  "@sigo/state/react",
  "zustand",
  "zustand/react",
  "zustand/traditional",
]);
const middlewarePackages = new Set(["zustand/middleware", "zustand/middleware/immer"]);
const queryFactories = new Set([
  "packages/state/src/query-client.ts",
  "packages/state/src/testing.ts",
]);

function memberName(node) {
  if (!node.computed && node.property.type === "Identifier") return node.property.name;
  if (node.computed && node.property.type === "Literal") return node.property.value;
  return undefined;
}

export const stateRule = {
  meta: { schema: [], messages: { state: "{{reason}}" } },
  create(context) {
    const path = relative(context.cwd, context.filename).split(sep).join("/");
    const statePackage = path.startsWith("packages/state/src/");
    const bindings = new Map();
    const namespaces = new Map();
    function report(node, reason) {
      context.report({ node, messageId: "state", data: { reason } });
    }
    function rejectNamed(node, source, name) {
      if (!statePackage && source === "react" && name === "useSyncExternalStore") {
        report(node, "Subscribe to client state through @sigo/state/react selectors.");
      } else if (storePackages.has(source) && source.startsWith("zustand") && name === "create") {
        report(node, "Use createStore from @sigo/state for React-free Store creation.");
      } else if (!statePackage && middlewarePackages.has(source) && name === "persist") {
        report(node, "Use createPersistedStore from @sigo/state for validated persistence.");
      }
    }
    function sourceAndName(callee) {
      if (callee.type === "Identifier") return bindings.get(callee.name) ?? [];
      if (callee.type !== "MemberExpression" || callee.object.type !== "Identifier") return [];
      return [namespaces.get(callee.object.name), memberName(callee)];
    }
    return {
      Program(node) {
        for (const declaration of node.body) {
          if (declaration.type === "ImportDeclaration" && declaration.importKind !== "type") {
            const source = declaration.source.value;
            for (const specifier of declaration.specifiers) {
              if (specifier.type === "ImportNamespaceSpecifier") {
                namespaces.set(specifier.local.name, source);
              } else if (specifier.type === "ImportSpecifier" && specifier.importKind !== "type") {
                const name = specifier.imported.name ?? specifier.imported.value;
                bindings.set(specifier.local.name, [source, name]);
                rejectNamed(specifier, source, name);
              } else if (specifier.type === "ImportDefaultSpecifier") {
                if (source === "zustand") rejectNamed(specifier, source, "create");
                if (source === "react") namespaces.set(specifier.local.name, source);
              }
            }
          }
        }
      },
      ExportNamedDeclaration(node) {
        if (!node.source || node.exportKind === "type") return;
        for (const specifier of node.specifiers) {
          rejectNamed(specifier, node.source.value, specifier.local.name ?? specifier.local.value);
        }
      },
      VariableDeclarator(node) {
        if (node.id.type !== "ObjectPattern" || node.init?.type !== "Identifier") return;
        if (namespaces.get(node.init.name) !== "react") return;
        for (const property of node.id.properties) {
          if (property.type === "Property") {
            const name =
              property.key.type === "Identifier" ? property.key.name : property.key.value;
            rejectNamed(property, "react", name);
          }
        }
      },
      MemberExpression(node) {
        const [source, name] = sourceAndName(node);
        if (source && name) rejectNamed(node, source, name);
      },
      CallExpression(node) {
        const [source, name] = sourceAndName(node.callee);
        if (
          storePackages.has(source) &&
          (name === "useStore" || name === "useStoreWithEqualityFn") &&
          (node.arguments.length < 2 ||
            (node.arguments[1].type === "Identifier" && node.arguments[1].name === "undefined") ||
            (node.arguments[1].type === "Literal" && node.arguments[1].value == null))
        ) {
          report(node, "Pass an explicit selector when subscribing to a Store.");
        }
      },
      NewExpression(node) {
        const [source, name] = sourceAndName(node.callee);
        if (name === "QueryClient" && queryPackages.has(source) && !queryFactories.has(path)) {
          report(node, "Use createSigoQueryClient or createTestQueryClient.");
        }
      },
    };
  },
};
