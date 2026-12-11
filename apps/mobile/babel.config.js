// babel-preset-expo handles RN/Hermes transpilation (including TS).
// NativeWind v4: `jsxImportSource: "nativewind"` + `nativewind/babel` compiles className into RN styles.
// React Compiler is enabled via app.json experiments.reactCompiler and wired by babel-preset-expo per Expo conventions.

/**
 * Hermes rejects destructured rest parameters such as `(...[input, options = {}]) => ...` (used by `@orpc/*`).
 * Rewrite any `RestElement` whose argument is a binding pattern into a named rest parameter plus a leading
 * destructuring declaration in the function body.
 */
function transformDestructuredRestParams({ types: t }) {
  return {
    visitor: {
      Function(path) {
        const params = path.get("params");
        const last = params[params.length - 1];
        if (!last || !last.isRestElement() || last.node.argument.type === "Identifier") return;
        const pattern = last.node.argument;
        const tempId = path.scope.generateUidIdentifier("rest");
        last.node.argument = tempId;
        const body = path.get("body");
        const decl = t.variableDeclaration("let", [t.variableDeclarator(pattern, tempId)]);
        if (body.isBlockStatement()) {
          body.unshiftContainer("body", decl);
        } else {
          body.replaceWith(t.blockStatement([decl, t.returnStatement(body.node)]));
        }
      },
    },
  };
}

module.exports = function (api) {
  api.cache(true);
  return {
    presets: [["babel-preset-expo", { jsxImportSource: "nativewind" }], "nativewind/babel"],
    plugins: [transformDestructuredRestParams],
  };
};
