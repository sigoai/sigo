import { parseMarkdownToMdast, resolveMarkdownLinkTarget, slugifyHeading } from "@sigo/code-view";
import { toJsxRuntime, type Components } from "hast-util-to-jsx-runtime";
import { toHast } from "mdast-util-to-hast";
import { createContext, use, useRef, type MouseEvent, type ReactNode, type RefObject } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";

import { MarkdownPre } from "../../ui/code/markdown-pre.tsx";
import { rehypeHonestLinks, safeUrl } from "../../ui/code/reply-links.ts";
import { textOf } from "../../ui/lib/text-of.ts";

// A Markdown file as a page. The file is not trusted: its raw HTML is left out, an image shows only
// its text because loading one tells its server about the reader, and a link goes to a web page or to
// a file of the same folder.

interface Document {
  readonly path: string;
  readonly page: RefObject<HTMLElement | null>;
  readonly onOpenFile: (path: string) => void;
}

const DocumentContext = createContext<Document | undefined>(undefined);

const linkClass = "text-inherit underline decoration-fg-subtle underline-offset-3";

function Link({ href = "", children }: { href?: string; children?: ReactNode }) {
  const document = use(DocumentContext);
  const target = resolveMarkdownLinkTarget(document?.path ?? "", href);
  if (target.kind === "external" || href.startsWith("mailto:")) {
    const url = safeUrl(href)?.href;
    if (!url) return <span>{children}</span>;
    return (
      <a href={url} target="_blank" rel="noopener noreferrer" className={linkClass}>
        {children}
      </a>
    );
  }
  if (!document || target.kind === "unsafe") return <span>{children}</span>;
  const follow = (event: MouseEvent) => {
    event.preventDefault();
    if (target.kind === "file") return document.onOpenFile(target.path);
    const id = slugifyHeading(target.hash);
    [...(document.page.current?.querySelectorAll<HTMLElement>("[data-heading]") ?? [])]
      .find((heading) => heading.dataset.heading === id)
      ?.scrollIntoView({ block: "start" });
  };
  // A button: the address of a file on a computer means nothing to the browser.
  return (
    <button
      type="button"
      className={`${linkClass} inline cursor-pointer border-0 bg-transparent p-0 text-start [font:inherit]`}
      onClick={follow}
    >
      {children}
    </button>
  );
}

type Level = "h1" | "h2" | "h3" | "h4" | "h5" | "h6";

function Heading({ level: Tag, children }: { level: Level; children?: ReactNode }) {
  // Not an `id`: the file must not name elements of this page.
  return <Tag data-heading={slugifyHeading(textOf(children))}>{children}</Tag>;
}

function Table({ children }: { children?: ReactNode }) {
  return (
    <div className="max-w-full overflow-x-auto">
      <table className="w-full min-w-max border-collapse text-left">{children}</table>
    </div>
  );
}

function Image({ alt }: { alt?: string }) {
  return alt ? <span className="text-fg-subtle">{alt}</span> : null;
}

const COMPONENTS: Partial<Components> = {
  a: Link,
  pre: MarkdownPre,
  table: Table,
  img: Image,
  h1: ({ children }) => <Heading level="h1">{children}</Heading>,
  h2: ({ children }) => <Heading level="h2">{children}</Heading>,
  h3: ({ children }) => <Heading level="h3">{children}</Heading>,
  h4: ({ children }) => <Heading level="h4">{children}</Heading>,
  h5: ({ children }) => <Heading level="h5">{children}</Heading>,
  h6: ({ children }) => <Heading level="h6">{children}</Heading>,
};

/** The FilePeek board's page: 15px text, 22px and 17px headings, at most 680px wide. */
const PAGE_CLASS = [
  "flex max-w-170 min-w-0 flex-col gap-3 px-7 pt-3 pb-7 text-body-xl wrap-break-word text-pretty text-fg",
  "[&_h1]:m-0 [&_h1]:text-headline [&_h1]:font-semibold",
  "[&_h2]:mt-3 [&_h2]:mb-0 [&_h2]:text-title-lg [&_h2]:font-semibold",
  "[&_:is(h3,h4,h5,h6)]:mt-2 [&_:is(h3,h4,h5,h6)]:mb-0 [&_:is(h3,h4,h5,h6)]:text-body-xl [&_:is(h3,h4,h5,h6)]:font-semibold",
  "[&_:is(p,ol,ul,blockquote)]:m-0 [&_p]:text-inherit",
  "[&_:is(ol,ul)]:pl-5 [&_ol]:list-decimal [&_ul]:list-disc",
  "[&_blockquote]:pl-5 [&_blockquote]:text-fg-muted",
  "[&_hr]:my-2 [&_hr]:w-full [&_hr]:border-0 [&_hr]:border-t [&_hr]:border-line",
  "[&_:is(td,th)]:border-0 [&_:is(td,th)]:py-2 [&_:is(td,th)]:pr-4 [&_:is(td,th)]:pl-0 [&_table]:m-0 [&_th]:w-auto [&_th]:bg-transparent [&_th]:text-inherit [&_th]:font-medium [&_th]:text-fg-muted",
  "[&_tr]:border-t [&_tr]:border-line [&_thead_tr]:border-t-0",
  "[&_:not(pre)>code]:rounded-inner [&_:not(pre)>code]:bg-fill-regular [&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-body",
].join(" ");

export function MarkdownDocument({
  path,
  text,
  onOpenFile,
}: {
  /** The file's path in its folder, which its links start from. */
  readonly path: string;
  readonly text: string;
  readonly onOpenFile: (path: string) => void;
}) {
  const page = useRef<HTMLElement>(null);
  const tree = toHast(parseMarkdownToMdast(text), { allowDangerousHtml: false });
  rehypeHonestLinks()(tree);
  return (
    <DocumentContext value={{ path, page, onOpenFile }}>
      <div
        role="region"
        aria-label="File content"
        // A focusable region scrolls with the keyboard.
        tabIndex={0}
        className="min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset"
      >
        <article ref={page} data-slot="markdown-document" className={PAGE_CLASS}>
          {toJsxRuntime(tree, {
            Fragment,
            jsx,
            jsxs,
            components: COMPONENTS,
            ignoreInvalidStyle: true,
          })}
        </article>
      </div>
    </DocumentContext>
  );
}
