import { resolveWrapMode, splitCodeLines } from "@sigo/code-view";
import {
  Children,
  isValidElement,
  type ComponentPropsWithoutRef,
  type ReactElement,
  type ReactNode,
} from "react";

import { thinScrollPointer } from "../lib/thin-scroll.ts";
import { renderTokenizedLine } from "./code-line-viewer.tsx";
import { useSyntaxHighlight } from "./syntax-highlight-client.ts";

function extractPlainText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractPlainText).join("");
  if (isValidElement<{ readonly children?: ReactNode }>(node)) {
    return extractPlainText(node.props.children);
  }
  return "";
}

function extractFencedCode(
  children: ReactNode,
): { readonly code: string; readonly lang: string } | null {
  const list = Children.toArray(children);
  if (list.length !== 1) return null;
  const only = list[0];
  if (!isValidElement<{ readonly className?: string; readonly children?: ReactNode }>(only)) {
    return null;
  }
  const className = typeof only.props.className === "string" ? only.props.className : "";
  const match = /\blanguage-([^\s]+)/.exec(className);
  const lang = match?.[1] ?? "";
  const code = extractPlainText(only.props.children);
  return { code, lang };
}

function MarkdownCodeBlock({
  code,
  lang,
}: {
  readonly code: string;
  readonly lang: string;
}): ReactElement {
  const lines = splitCodeLines(code);
  const highlight = useSyntaxHighlight({
    code,
    pathOrLang: lang,
    enabled: lang.length > 0,
    sensitive: false,
  });

  return (
    <pre
      {...thinScrollPointer}
      className="file-peek-md-pre thin-scroll"
      data-slot="markdown-code-block"
      data-wrap={resolveWrapMode("code")}
      data-language={highlight.language ?? undefined}
      data-highlight-state={highlight.state}
    >
      <code className="file-peek-md-code-block">
        {(() => {
          const lineNodes: ReactNode[] = [];
          let charOffset = 0;
          for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
            const line = lines[lineIdx] ?? "";
            const tokens = highlight.tokens?.[lineIdx];
            const lineKey = `md-line-${charOffset}`;
            charOffset += line.length + 1;
            lineNodes.push(
              <span key={lineKey} className="file-peek-md-code-line">
                {tokens ? renderTokenizedLine(tokens, line) : line || " "}
                {lineIdx < lines.length - 1 ? "\n" : null}
              </span>,
            );
          }
          return lineNodes;
        })()}
      </code>
    </pre>
  );
}

/** Syntax-highlighted `<pre>` component for fenced Markdown code blocks. */
export function MarkdownPre(props: ComponentPropsWithoutRef<"pre">): ReactElement {
  const fenced = extractFencedCode(props.children);
  if (fenced) {
    return <MarkdownCodeBlock code={fenced.code} lang={fenced.lang} />;
  }
  return (
    <pre
      {...thinScrollPointer}
      className="file-peek-md-pre thin-scroll"
      data-wrap={resolveWrapMode("code")}
    >
      {props.children}
    </pre>
  );
}
