import { resolveWrapMode, splitCodeLines } from "@sigo/code-view";
import {
  Children,
  isValidElement,
  type ComponentPropsWithoutRef,
  type ReactElement,
  type ReactNode,
} from "react";

import { copyText } from "../lib/clipboard.ts";
import { thinScrollPointer } from "../lib/thin-scroll.ts";
import { useCopied } from "../use-copied.ts";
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
  sensitive,
}: {
  readonly code: string;
  readonly lang: string;
  readonly sensitive: boolean;
}): ReactElement {
  const lines = splitCodeLines(code);
  const highlight = useSyntaxHighlight({
    code,
    pathOrLang: lang,
    enabled: lang.length > 0,
    sensitive,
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

/** A code block of a reply: on a faint ground with Copy in its corner (ChatBlocks board). Its text is never cached. */
export function ReplyCodeBlock(props: ComponentPropsWithoutRef<"pre">): ReactElement {
  const fenced = extractFencedCode(props.children);
  const code = fenced ? fenced.code.replace(/\n$/, "") : extractPlainText(props.children);
  const [copied, copy] = useCopied();
  return (
    <div data-slot="reply-code-block" className="relative min-w-0">
      {fenced ? (
        <MarkdownCodeBlock code={code} lang={fenced.lang} sensitive />
      ) : (
        <MarkdownPre {...props} />
      )}
      <button
        type="button"
        aria-label={copied ? "Copied" : "Copy code"}
        onClick={() =>
          copy(() => copyText(code, "The code was not copied. Select it and copy it."))
        }
        className="absolute top-2 right-2 h-7 cursor-pointer rounded-row border-0 bg-transparent px-2 text-label text-fg-subtle transition-colors hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

/** Syntax-highlighted `<pre>` component for fenced Markdown code blocks. */
export function MarkdownPre(props: ComponentPropsWithoutRef<"pre">): ReactElement {
  const fenced = extractFencedCode(props.children);
  if (fenced) {
    return <MarkdownCodeBlock code={fenced.code} lang={fenced.lang} sensitive={false} />;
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
