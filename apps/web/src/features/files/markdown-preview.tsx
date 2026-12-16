import {
  parseMarkdownToMdast,
  resolveMarkdownLinkTarget,
  resolveWrapMode,
  slugifyHeading,
  splitCodeLines,
} from "@sigo/code-view";
import { toJsxRuntime, type Components } from "hast-util-to-jsx-runtime";
import { Check, Copy } from "lucide-react";
import { toHast } from "mdast-util-to-hast";
import {
  Children,
  createContext,
  isValidElement,
  useContext,
  useRef,
  type ComponentPropsWithoutRef,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";

import { thinScrollPointer, useCopied } from "../../ui/index.ts";
import { renderTokenizedLine } from "./code-line-viewer.tsx";
import { useSyntaxHighlight, type SyntaxHighlightClient } from "./syntax-highlight-client.ts";

// Markdown preview renderer (ADR-0039, Decision 0081, FilePeek `markdown` state, SIGO-424):
// - Parses Markdown once via `@sigo/code-view` (`remark-parse` + `remark-gfm`) into shared `mdast`.
// - Converts `mdast` -> `hast` with `allowDangerousHtml: false` (raw HTML is NEVER rendered).
// - Renders via `hast-util-to-jsx-runtime` with module-level React components.
// - Fenced code blocks share the exact same Web Worker syntax highlighter (`useSyntaxHighlight`) and scroll horizontally.
// - Relative links open inside Peek; `#anchors` scroll within the article; unsafe schemes render as inert text.
// - The `chat` variant (Decision 0089) sizes the article for a Chat message, captions code blocks with their
//   language and a Copy button, and never loads images.

export interface MarkdownContentProps {
  readonly path: string;
  readonly text: string;
  readonly sensitive?: boolean | undefined;
  readonly onOpenFileLink?: ((targetPath: string) => void) | undefined;
  readonly highlightClient?: SyntaxHighlightClient | undefined;
  /** `chat` renders inside a Chat message (Decision 0089); `document` is the file preview. */
  readonly variant?: "document" | "chat" | undefined;
  /**
   * Copies a fenced code block's source; chat code blocks show `Copy` only when given. Resolves `false` when the copy
   * failed, so the button keeps `Copy` instead of showing `Copied`.
   */
  readonly onCopyCode?: ((code: string) => Promise<boolean> | boolean) | undefined;
}

export interface MarkdownPreviewProps extends Omit<MarkdownContentProps, "variant" | "onCopyCode"> {
  readonly ariaLabel?: string | undefined;
}

interface MarkdownRenderContextValue {
  readonly currentPath: string;
  readonly sensitive: boolean;
  readonly onOpenFileLink: ((targetPath: string) => void) | undefined;
  readonly highlightClient: SyntaxHighlightClient | undefined;
  readonly articleRef: RefObject<HTMLElement | null>;
  readonly variant: "document" | "chat";
  readonly onCopyCode: MarkdownContentProps["onCopyCode"];
}

const MarkdownRenderContext = createContext<MarkdownRenderContextValue | null>(null);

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
  const ctx = useContext(MarkdownRenderContext);
  const lines = splitCodeLines(code);
  const highlight = useSyntaxHighlight({
    code,
    pathOrLang: lang,
    enabled: lang.length > 0,
    sensitive: ctx?.sensitive ?? false,
    client: ctx?.highlightClient,
  });

  const pre = (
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
  if (ctx?.variant !== "chat") return pre;
  const onCopyCode = ctx.onCopyCode;
  return (
    <figure className="file-peek-md-figure">
      <figcaption className="file-peek-md-caption">
        <span className="file-peek-md-caption-lang">{lang}</span>
        {onCopyCode && <CopyCodeButton code={lines.join("\n")} onCopyCode={onCopyCode} />}
      </figcaption>
      {pre}
    </figure>
  );
}

/** A chat code block's Copy: shows `Copied` with a check for a moment instead of raising a toast (decision 0148). */
function CopyCodeButton({
  code,
  onCopyCode,
}: {
  readonly code: string;
  readonly onCopyCode: NonNullable<MarkdownContentProps["onCopyCode"]>;
}): ReactElement {
  const [copied, copy] = useCopied();
  return (
    <button
      type="button"
      aria-label={copied ? "Copied" : "Copy code"}
      className="file-peek-md-copy"
      onClick={() => copy(() => onCopyCode(code))}
    >
      {copied ? (
        <Check aria-hidden="true" className="size-3" strokeWidth={1.75} />
      ) : (
        <Copy aria-hidden="true" className="size-3" />
      )}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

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

function MarkdownInlineCode(props: ComponentPropsWithoutRef<"code">): ReactElement {
  return <code className="file-peek-md-inline-code">{props.children}</code>;
}

function MarkdownAnchor(props: ComponentPropsWithoutRef<"a">): ReactElement {
  const ctx = useContext(MarkdownRenderContext);
  const href = typeof props.href === "string" ? props.href : "";
  const resolved = resolveMarkdownLinkTarget(ctx?.currentPath ?? "", href);

  if (resolved.kind === "unsafe") {
    return <span className="file-peek-md-unsafe-link">{props.children}</span>;
  }

  if (resolved.kind === "external") {
    return (
      <a
        href={resolved.href}
        className="file-peek-md-link"
        data-link-kind="external"
        target="_blank"
        rel="noopener noreferrer"
      >
        {props.children}
      </a>
    );
  }

  if (resolved.kind === "anchor") {
    function handleAnchorClick(event: ReactMouseEvent<HTMLAnchorElement>): void {
      event.preventDefault();
      if (resolved.kind !== "anchor") return;
      const root = ctx?.articleRef.current;
      if (!root) return;
      const targetId = slugifyHeading(resolved.hash);
      const headings = root.querySelectorAll<HTMLElement>(
        "h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]",
      );
      for (const heading of headings) {
        if (heading.id === targetId) {
          heading.scrollIntoView({ block: "start" });
          break;
        }
      }
    }

    return (
      <a
        href={`#${resolved.hash}`}
        className="file-peek-md-link"
        data-link-kind="anchor"
        onClick={handleAnchorClick}
      >
        {props.children}
      </a>
    );
  }

  // Chat has no file root to resolve against, so relative links stay text instead of dead anchors.
  if (ctx?.variant === "chat" && !ctx.onOpenFileLink) {
    return <span className="file-peek-md-unsafe-link">{props.children}</span>;
  }

  function handleFileClick(event: ReactMouseEvent<HTMLAnchorElement>): void {
    event.preventDefault();
    if (resolved.kind === "file") {
      ctx?.onOpenFileLink?.(resolved.path);
    }
  }

  return (
    <a
      href={resolved.path}
      className="file-peek-md-link"
      data-link-kind="file"
      onClick={handleFileClick}
    >
      {props.children}
    </a>
  );
}

function createHeadingComponent(tag: "h1" | "h2" | "h3" | "h4" | "h5" | "h6") {
  return function MarkdownHeading(props: ComponentPropsWithoutRef<typeof tag>): ReactElement {
    const id = slugifyHeading(extractPlainText(props.children)) || undefined;
    const Tag = tag;
    return <Tag id={id}>{props.children}</Tag>;
  };
}

function MarkdownTable(props: ComponentPropsWithoutRef<"table">): ReactElement {
  return (
    <div {...thinScrollPointer} className="file-peek-md-table-wrap thin-scroll">
      <table>{props.children}</table>
    </div>
  );
}

function MarkdownImage(props: ComponentPropsWithoutRef<"img">): ReactElement | null {
  const ctx = useContext(MarkdownRenderContext);
  const src = typeof props.src === "string" ? props.src.trim() : "";
  const alt = typeof props.alt === "string" ? props.alt : "";
  // Chat never fetches images: agent output can carry attacker-chosen URLs that leak data when loaded.
  if (ctx?.variant === "chat" || !/^https?:\/\//i.test(src)) {
    return alt ? <span className="file-peek-md-image-alt">{alt}</span> : null;
  }
  return <img src={src} alt={alt} loading="lazy" className="file-peek-md-image" />;
}

const MARKDOWN_COMPONENTS: Partial<Components> = {
  pre: MarkdownPre,
  code: MarkdownInlineCode,
  a: MarkdownAnchor,
  h1: createHeadingComponent("h1"),
  h2: createHeadingComponent("h2"),
  h3: createHeadingComponent("h3"),
  h4: createHeadingComponent("h4"),
  h5: createHeadingComponent("h5"),
  h6: createHeadingComponent("h6"),
  table: MarkdownTable,
  img: MarkdownImage,
};

/** Markdown article without a scroll region: the file preview wraps it, Chat messages embed it. */
export function MarkdownContent({
  path,
  text,
  sensitive = false,
  onOpenFileLink,
  highlightClient,
  variant = "document",
  onCopyCode,
}: MarkdownContentProps) {
  const articleRef = useRef<HTMLElement | null>(null);
  const mdast = parseMarkdownToMdast(text);
  // Strict security requirement (ADR-0039): allowDangerousHtml MUST stay false so raw HTML is never rendered.
  const hast = toHast(mdast, { allowDangerousHtml: false });
  const content = toJsxRuntime(hast, {
    Fragment,
    jsx,
    jsxs,
    components: MARKDOWN_COMPONENTS,
  });

  return (
    <MarkdownRenderContext
      value={{
        currentPath: path,
        sensitive,
        onOpenFileLink,
        highlightClient,
        articleRef,
        variant,
        onCopyCode,
      }}
    >
      <article ref={articleRef} className="file-peek-markdown" data-variant={variant}>
        {content}
      </article>
    </MarkdownRenderContext>
  );
}

export function MarkdownPreview({ ariaLabel = "File content", ...content }: MarkdownPreviewProps) {
  return (
    <div
      role="region"
      aria-label={ariaLabel}
      className="file-peek-markdown-scroll"
      data-slot="file-peek-markdown"
      data-wrap={resolveWrapMode("markdown-preview")}
    >
      <MarkdownContent {...content} />
    </div>
  );
}
