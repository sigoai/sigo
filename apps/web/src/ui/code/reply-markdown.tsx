import { completeStreamingMarkdown } from "@sigo/streaming-render";
import type { ReactNode } from "react";
import {
  Streamdown,
  parseMarkdownIntoBlocks,
  type Components,
  type ExtraProps,
  type StreamdownProps,
} from "streamdown";

import { thinScrollPointer } from "../lib/thin-scroll.ts";
import { cn } from "../lib/utils.ts";
import { ReplyCodeBlock } from "./markdown-pre.tsx";
import { rehypeHonestLinks, safeUrl } from "./reply-links.ts";

const REHYPE_PLUGINS: NonNullable<StreamdownProps["rehypePlugins"]> = [rehypeHonestLinks];
const REHYPE_OPTIONS = { allowDangerousHtml: false };
const LINK_SAFETY = { enabled: false };
const HIDDEN_ELEMENTS = ["img"];

function safeLink(url: string, key: string, node: Readonly<{ tagName: string }>) {
  if (key !== "href" || node.tagName !== "a") return null;
  return safeUrl(url)?.href ?? null;
}

function ReplyLink({
  href,
  children,
}: ExtraProps & { href?: string | undefined; children?: ReactNode }) {
  return href ? (
    <a
      href={href}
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
  return (
    <Streamdown
      className={cn(REPLY_CLASS, className)}
      mode={live ? "streaming" : "static"}
      parseIncompleteMarkdown={false}
      parseMarkdownIntoBlocksFn={splitLiveMarkdown}
      components={COMPONENTS}
      skipHtml
      disallowedElements={HIDDEN_ELEMENTS}
      rehypePlugins={REHYPE_PLUGINS}
      remarkRehypeOptions={REHYPE_OPTIONS}
      urlTransform={safeLink}
      linkSafety={LINK_SAFETY}
      controls={false}
    >
      {text}
    </Streamdown>
  );
}
