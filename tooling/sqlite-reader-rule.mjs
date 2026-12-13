// sqlite-reader (ADR-0068): production code opens SQLite for reading through `openSqliteReader`
// from `@sigo/sqlite-store`. The compiled Bun runtime cannot open a closed WAL database read-only
// once its sidecar files are gone, which once kept the Host daemon from starting. Unit tests live
// in tooling/tests/sqlite-reader-rule.test.mjs.
import { relative, sep } from "node:path";

const testPath =
  /(?:\.test\.[^/]+$|\.spec\.[^/]+$|\.test-support\.[^/]+$|(?:^|\/)(?:test|tests|testing)(?:\/|$))/;

function isProduction(root, file) {
  const path = relative(root, file).split(sep).join("/");
  return /^(?:apps|contexts|packages)\//.test(path) && !testPath.test(path);
}

function isTrue(node) {
  return node?.type === "Literal" && node.value === true;
}

/** Return true when an options object literal sets `readOnly: true`. */
function setsReadOnly(options) {
  if (options?.type !== "ObjectExpression") return false;
  return options.properties.some(
    (property) =>
      property.type === "Property" &&
      !property.computed &&
      ((property.key.type === "Identifier" && property.key.name === "readOnly") ||
        (property.key.type === "Literal" && property.key.value === "readOnly")) &&
      isTrue(property.value),
  );
}

export const sqliteReaderRule = {
  meta: {
    schema: [],
    messages: {
      readOnly:
        "Open SQLite for reads with openSqliteReader from @sigo/sqlite-store; read-only mode cannot open a closed WAL database in Bun (ADR-0068).",
    },
  },
  create(context) {
    if (!isProduction(context.cwd, context.filename)) return {};
    return {
      NewExpression(node) {
        if (node.callee.type !== "Identifier" || node.callee.name !== "DatabaseSync") return;
        if (setsReadOnly(node.arguments[1])) context.report({ node, messageId: "readOnly" });
      },
    };
  },
};
