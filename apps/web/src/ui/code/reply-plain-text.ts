// What only looks like a tag or a formula stays as it was written: `Vec<string>`, `$5-$10`, `$HOME/$USER`.

/** The parts of an mdast node that this reads and writes. */
interface Node {
  type: string;
  value?: string;
  children?: Node[];
  data?: unknown;
  position?: { start: { offset?: number }; end: { offset?: number } };
}

/** Tags that only shape text; any other shows as written. */
const SHAPING_TAGS = new Set(
  "b br del details em i ins kbd mark s small strong sub summary sup u".split(" "),
);
const TAG = /<\/?([a-z][\w-]*)/gi;

function onlyShapesText(html: string): boolean {
  return [...html.matchAll(TAG)].every(([, name]) => SHAPING_TAGS.has(name?.toLowerCase() ?? ""));
}

/** `$…$` with no space inside its dollars and no word around them, so `$5 and $10` stays two prices. */
const FORMULA = /(?<![\\$\w])\$(?!\s)([^$\n]*[^\s$\\])\$(?![\w$])/g;

/** The plugin pairs every two dollars. When a pair is no formula, the text around it pairs again by the rule above. */
function pairDollars(children: readonly Node[], source: string): Node[] {
  const paired: Node[] = [];
  for (let at = 0; at < children.length; at += 1) {
    const run: Node[] = [];
    let written = "";
    for (let child = children[at + run.length]; child; child = children[at + run.length]) {
      if (child.type === "text") written += child.value ?? "";
      else if (child.type === "inlineMath")
        written += source.slice(child.position?.start.offset, child.position?.end.offset);
      else break;
      run.push(child);
    }
    const formulas = run.filter((child) => child.type === "inlineMath").length;
    if (formulas === 0 || written.includes("$$")) paired.push(...run);
    else paired.push(...splitFormulas(written));
    const other = children[at + run.length];
    if (other) paired.push(other);
    at += run.length;
  }
  return paired;
}

function splitFormulas(written: string): Node[] {
  // The pattern has one group, so every second part is a formula.
  return written.split(FORMULA).flatMap((value, at): Node[] => {
    if (value === "") return [];
    if (at % 2 === 0) return [{ type: "text", value }];
    const data = {
      hName: "code",
      hProperties: { className: ["language-math", "math-inline"] },
      hChildren: [{ type: "text", value }],
    };
    return [{ type: "inlineMath", value, data }];
  });
}

function visit(node: Node, source: string): void {
  if (!node.children) return;
  for (const child of node.children) {
    if (child.type === "html" && !onlyShapesText(child.value ?? "")) child.type = "text";
    visit(child, source);
  }
  if (node.children.some((child) => child.type === "inlineMath"))
    node.children = pairDollars(node.children, source);
}

export function remarkPlainText() {
  return (tree: Node, file: { value: unknown }): void => visit(tree, String(file.value));
}
