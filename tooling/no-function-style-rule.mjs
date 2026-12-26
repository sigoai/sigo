// no-function-style: NativeWind spreads every inline `style` into an object, so a function style such as
// `style={({ pressed }) => [...]}` on `Pressable` becomes `{}` without a warning and the view loses its whole layout.
// Pressed looks come from `className` (`active:opacity-60`). Component tests replace NativeWind with a double, so they
// cannot see the loss. Unit tests live in tooling/tests/no-function-style-rule.test.mjs.
import { relative, sep } from "node:path";

const SCOPE = /^apps\/mobile\/src\/.*\.tsx$/;
const EXCLUDED = /(?:\.test\.|\/test\/)/;
const FUNCTION_TYPES = new Set(["ArrowFunctionExpression", "FunctionExpression"]);

export const noFunctionStyleRule = {
  meta: {
    schema: [],
    messages: {
      functionStyle:
        "NativeWind drops a function `style`. Pass a plain style and put the pressed look in className (`active:opacity-60`).",
    },
  },
  create(context) {
    const path = relative(context.cwd, context.filename).split(sep).join("/");
    if (!SCOPE.test(path) || EXCLUDED.test(path)) return {};
    return {
      JSXAttribute(node) {
        if (node.name?.name !== "style") return;
        if (node.value?.type !== "JSXExpressionContainer") return;
        if (!FUNCTION_TYPES.has(node.value.expression.type)) return;
        context.report({ node, messageId: "functionStyle" });
      },
    };
  },
};
