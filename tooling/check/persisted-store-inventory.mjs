// This test-only oxlint plugin extracts the registry without importing browser or native modules.
function property(node, name) {
  return node?.type === "ObjectExpression"
    ? node.properties.find(
        (entry) =>
          entry.type === "Property" &&
          !entry.computed &&
          (entry.key.name ?? entry.key.value) === name,
      )?.value
    : undefined;
}

function unwrap(node) {
  return node?.type === "TSAsExpression" || node?.type === "TSSatisfiesExpression"
    ? unwrap(node.expression)
    : node;
}

function literal(node) {
  return node?.type === "Literal" && typeof node.value === "string" ? node.value : undefined;
}

function keyName(node) {
  if (node?.type === "TemplateLiteral") {
    const prefix = node.quasis[0]?.value.cooked;
    return node.expressions.length > 0 && prefix ? `${prefix}*` : prefix;
  }
  return literal(node);
}

export default {
  meta: { name: "inventory" },
  rules: {
    "persisted-store": {
      meta: {
        schema: [],
        messages: {
          row: "{{row}}",
          missing: "Declare persistence key, medium and retention as static metadata.",
        },
      },
      create(context) {
        const bindings = new Set();
        const namespaces = new Set();
        const declarations = new Map();
        const calls = [];

        function value(node) {
          return unwrap(node?.type === "Identifier" ? declarations.get(node.name) : node);
        }

        return {
          ImportDeclaration(node) {
            if (node.source.value !== "@sigo/state") return;
            for (const specifier of node.specifiers) {
              if (specifier.imported?.name === "createPersistedStore")
                bindings.add(specifier.local.name);
              if (specifier.type === "ImportNamespaceSpecifier")
                namespaces.add(specifier.local.name);
            }
          },
          VariableDeclarator(node) {
            // A `for (const name of names)` binding has no initializer and must not hide a same-named key.
            if (node.id.type === "Identifier" && node.parent.kind === "const" && node.init) {
              declarations.set(node.id.name, unwrap(node.init));
            }
          },
          CallExpression(node) {
            calls.push(node);
          },
          "Program:exit"() {
            for (const call of calls) {
              const callee = call.callee;
              const factory =
                callee.type === "Identifier"
                  ? bindings.has(callee.name)
                  : callee.type === "MemberExpression" &&
                    namespaces.has(callee.object.name) &&
                    (callee.property.name ?? callee.property.value) === "createPersistedStore";
              if (!factory) continue;
              const key = value(property(value(call.arguments[0]), "key"));
              const name = keyName(value(property(key, "name")));
              const medium = literal(value(property(key, "medium")));
              const retention = literal(value(property(key, "retention")));
              if (!name || !medium || !retention) {
                context.report({ node: call, messageId: "missing" });
              } else {
                context.report({
                  node: call,
                  messageId: "row",
                  data: { row: JSON.stringify([name, medium, retention]) },
                });
              }
            }
          },
        };
      },
    },
  },
};
