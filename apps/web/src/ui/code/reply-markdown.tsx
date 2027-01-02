import { completeStreamingMarkdown } from "@sigo/streaming-render";
import { createContext, use, useEffect, useState, type MouseEvent, type ReactNode } from "react";
import {
  Streamdown,
  defaultRehypePlugins,
  defaultRemarkPlugins,
  parseMarkdownIntoBlocks,
  type Components,
  type ExtraProps,
  type StreamdownProps,
} from "streamdown";

import { thinScrollPointer } from "../lib/thin-scroll.ts";
import { cn } from "../lib/utils.ts";
import { ReplyCodeBlock } from "./markdown-pre.tsx";
import { rehypeHonestLinks, safeUrl } from "./reply-links.ts";
import { remarkPlainText } from "./reply-plain-text.ts";

type RehypePlugins = NonNullable<StreamdownProps["rehypePlugins"]>;

// One set for every reply: Streamdown renders all of a reply again when any of these is a new object.
const REMARK_PLUGINS: NonNullable<StreamdownProps["remarkPlugins"]> = [
  ...Object.values(defaultRemarkPlugins),
  remarkPlainText,
];
const REHYPE_PLUGINS: RehypePlugins = [rehypeHonestLinks];
/** Streamdown's own way with HTML: read it, then keep only what is on its list of safe tags. */
const HTML_PLUGINS: RehypePlugins = [
  ...readHtml(defaultRehypePlugins["raw"], defaultRehypePlugins["sanitize"]),
  rehypeHonestLinks,
];
/** Reading HTML costs time, so only a reply with a tag does it. */
const HTML_TAG = /<\/?[a-z][^>]*>/i;
/** `$$ … $$`, or `$…$` that is not a price or a shell variable. */
const FORMULA = /\$\$|(?<![\\$\w])\$(?!\s)[^$\n]*[^\s$\\]\$(?![\d\w$])/;
const REHYPE_OPTIONS = { allowDangerousHtml: false };
const LINK_SAFETY = { enabled: false };
const HIDDEN_ELEMENTS = ["img"];

/** The list of safe tags lacks three that `reply-plain-text.ts` lets through. Never reads HTML without the list. */
function readHtml(
  raw: RehypePlugins[number] | undefined,
  sanitize: RehypePlugins[number] | undefined,
): RehypePlugins {
  if (!raw || !Array.isArray(sanitize)) return [];
  const [plugin, schema] = sanitize as [never, { tagNames?: string[] }];
  const tagNames = [...(schema.tagNames ?? []), "mark", "small", "u"];
  return [raw, [plugin, { ...schema, tagNames }] as RehypePlugins[number]];
}

type MathPlugins = NonNullable<StreamdownProps["plugins"]>;
let mathPlugins: MathPlugins | undefined;

/** The formula plugin, once a reply with a formula has brought it. */
function useMath(text: string): MathPlugins | undefined {
  const wanted = FORMULA.test(text);
  const [, setLoaded] = useState(mathPlugins !== undefined);
  useEffect(() => {
    if (!wanted || mathPlugins) return;
    let isShown = true;
    import("./reply-math.ts").then(
      ({ math }) => {
        mathPlugins ??= { math };
        if (isShown) setLoaded(true);
      },
      // Without KaTeX a formula reads as it was written; the next reply with one tries again.
      () => {},
    );
    return () => {
      isShown = false;
    };
  }, [wanted]);
  return wanted ? mathPlugins : undefined;
}

function safeLink(url: string, key: string, node: Readonly<{ tagName: string }>) {
  if (key !== "href" || node.tagName !== "a") return null;
  return safeUrl(url)?.href ?? null;
}

/** Opens a link of a reply where the person is. Answers false when it leads elsewhere, and a new tab opens. */
export const ReplyLinkContext = createContext<(href: string) => boolean>(() => false);

function ReplyLink({
  href,
  children,
}: ExtraProps & { href?: string | undefined; children?: ReactNode }) {
  const open = use(ReplyLinkContext);
  return href ? (
    <a
      href={href}
      onClick={(event: MouseEvent) => {
        const asNewTab = event.metaKey || event.ctrlKey || event.shiftKey;
        if (!asNewTab && open(href)) event.preventDefault();
      }}
      target="_blank"
      rel="noopener noreferrer"
      className="text-inherit underline decoration-fg-subtle underline-offset-3 [unicode-bidi:isolate]"
    >
      {children}
    </a>
  ) : (
    <span>{children}</span>
  );
}

function ReplyTable({ children }: ExtraProps & { children?: ReactNode }) {
  return (
    <div {...thinScrollPointer} className="thin-scroll max-w-full overflow-x-auto">
      <table className="w-full min-w-max border-collapse text-left">{children}</table>
    </div>
  );
}

function ReplyPre({ children }: ExtraProps & { children?: ReactNode }) {
  return <ReplyCodeBlock>{children}</ReplyCodeBlock>;
}

/** One column of text: 16px between blocks, tables as rows with a hairline between them, quotes set in and quiet. */
const REPLY_CLASS = [
  "flex min-w-0 flex-col gap-4 text-body-xl wrap-break-word text-pretty text-fg",
  "[&_:is(h1,h2,h3,h4,h5,h6)]:mt-1.5 [&_:is(h1,h2,h3,h4,h5,h6)]:-mb-2 [&_:is(h1,h2,h3,h4,h5,h6)]:text-body-xl [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold",
  "[&_:is(p,ol,ul,blockquote,hr)]:m-0 [&_p]:text-inherit",
  "[&_:is(ol,ul)]:pl-5 [&_li+li]:mt-1 [&_ol]:list-decimal [&_ul]:list-disc",
  "[&_table]:m-0 [&_table]:table-auto [&_table]:text-body-lg [&_:is(td,th)]:border-0 [&_:is(td,th)]:pl-0 [&_:is(td,th)]:pr-4 [&_td]:py-2",
  "[&_th]:bg-transparent [&_th]:pt-0 [&_th]:pb-2 [&_th]:text-body [&_th]:font-medium [&_th]:text-fg-muted",
  "[&_tr]:border-t-[0.5px] [&_tr]:border-line [&_thead_tr]:border-t-0",
  "[&_hr]:h-0 [&_hr]:border-0 [&_hr]:border-t [&_hr]:border-solid [&_hr]:border-fg/15",
  "[&_kbd]:rounded-inner [&_kbd]:bg-fill-regular [&_kbd]:px-1.5 [&_kbd]:py-0.5 [&_kbd]:font-mono [&_kbd]:text-body",
  "[&_mark]:rounded-inner [&_mark]:bg-accent-dim [&_mark]:px-0.5 [&_mark]:text-inherit",
  "[&_summary]:cursor-pointer [&_details[open]]:space-y-4",
  // oxlint-disable-next-line sigo/web-text-size -- relative to the text around it: KaTeX letters are smaller than Inter
  "[&_.katex]:text-[1.05em]! [&_.katex-display]:m-0!",
  "[&_blockquote]:pl-5 [&_blockquote]:text-fg-muted [&_blockquote]:italic",
].join(" ");

const COMPONENTS: Components = {
  a: ReplyLink,
  pre: ReplyPre,
  code: "code",
  // Text blocks look alike in Chat and Bot chat (ChatBlocks board).
  inlineCode: ({ children }) => (
    <code className="rounded-inner bg-fill-regular px-1.5 py-0.5 font-mono text-body text-fg">
      {children}
    </code>
  ),
  table: ReplyTable,
  // Plain elements: Streamdown draws its own frames and gaps around these.
  thead: "thead",
  tbody: "tbody",
  tr: "tr",
  th: "th",
  td: "td",
  blockquote: "blockquote",
  hr: "hr",
  p: "p",
  strong: "strong",
  em: "em",
  ol: "ol",
  ul: "ul",
  li: "li",
  h1: "h1",
  h2: "h2",
  h3: "h3",
  h4: "h4",
  h5: "h5",
  h6: "h6",
};

function splitLiveMarkdown(source: string): string[] {
  const blocks = parseMarkdownIntoBlocks(source);
  const tail = blocks.at(-1);
  if (tail !== undefined) blocks[blocks.length - 1] = completeStreamingMarkdown(tail);
  return blocks;
}

export function ReplyMarkdown({
  text,
  live = false,
  className,
}: {
  text: string;
  live?: boolean;
  /** Another size and color for the same text. */
  className?: string;
}) {
  const plugins = useMath(text);
  const hasHtml = HTML_TAG.test(text);
  return (
    <Streamdown
      {...(plugins ? { plugins } : {})}
      {...(plugins || hasHtml ? { remarkPlugins: REMARK_PLUGINS } : {})}
      className={cn(REPLY_CLASS, className)}
      mode={live ? "streaming" : "static"}
      parseIncompleteMarkdown={false}
      parseMarkdownIntoBlocksFn={splitLiveMarkdown}
      components={COMPONENTS}
      skipHtml={!hasHtml}
      disallowedElements={HIDDEN_ELEMENTS}
      rehypePlugins={hasHtml ? HTML_PLUGINS : REHYPE_PLUGINS}
      {...(hasHtml ? {} : { remarkRehypeOptions: REHYPE_OPTIONS })}
      urlTransform={safeLink}
      linkSafety={LINK_SAFETY}
      controls={false}
    >
      {text}
    </Streamdown>
  );
}
