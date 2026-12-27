// plain-spread: JSX props of NSH are getters, read again at every use. A JSX spread of anything but a plain name makes
// NSH evaluate its whole expression at each read of any prop of that element, so a condition around an element prop
// (`{...(props.tooltip !== undefined && { tooltip: props.tooltip })}`) built 52 tooltips for one icon button and threw
// them away. Shared Desktop controls take their own props out with `split` and pass the rest on by name.
// Unit tests live in tooling/tests/plain-spread-rule.test.mjs.
import { relative, sep } from "node:path";

const SCOPE = /^apps\/desktop\/src\/ui\/.*\.tsx$/;
const EXCLUDED = /\.(?:test|fixture)\./;

export const plainSpreadRule = {
  meta: {
    schema: [],
    messages: {
      plainSpread:
        "NSH evaluates this spread again at every prop read. Take the props with `const [passed] = split(props, [...])` and write `{...passed}`, or give the prop a value that may be undefined.",
    },
  },
  create(context) {
    const path = relative(context.cwd, context.filename).split(sep).join("/");
    if (!SCOPE.test(path) || EXCLUDED.test(path)) return {};
    return {
      JSXSpreadAttribute(node) {
        if (node.argument.type === "Identifier") return;
        context.report({ node, messageId: "plainSpread" });
      },
    };
  },
};
