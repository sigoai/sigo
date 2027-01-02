import { parseCollabMentionUrl } from "@sigo/collab/schema";
import type { TaskRow } from "@sigo/tasks/contract";
import { Check } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../ui/index.ts";
import { ExplainerMentionChip } from "../documents/explainer-mention-chip.tsx";
import { markdownChecklistStand, type ChecklistAnswer } from "./task-checklist-answer.ts";
import { CheckedBy, TaskChecklist } from "./task-checklist.tsx";
import { TaskAttachmentImage } from "./task-collab-image.tsx";
import {
  parseInlineMarkdown,
  parseMarkdownBlocks,
  type InlineMarkdownToken,
  type MarkdownBlock,
} from "./task-markdown.ts";

// Read-only Markdown Description section matching DeskTaskDetail (Decision 0075):
// renders paragraphs, headings, acceptance checklists (`- [ ]` / `- [x]`), lists, blockquotes,
// code blocks, and Workspace attachment images with NO visible "Description" heading.
// Used for offline unprefetched closed Task fallback (SIGO-655).

export interface TaskDescriptionSectionProps {
  readonly task: TaskRow;
  readonly readOnly: boolean;
  readonly serviceOrigin?: string | undefined;
  readonly getToken?: (() => Promise<string>) | undefined;
  readonly embedded?: boolean | undefined;
  /** What the newest result says about the checklist. */
  readonly answer?: ChecklistAnswer | undefined;
}

/** One line of Markdown, as it stands in a list. */
export function renderInlineMarkdown(markdown: string): ReactNode {
  return renderInlineTokens(parseInlineMarkdown(markdown));
}

function renderInlineTokens(tokens: readonly InlineMarkdownToken[]): ReactNode {
  return tokens.map((token, index) => {
    const key = `${token.kind}-${String(index)}`;
    switch (token.kind) {
      case "text":
        return token.text;
      case "strong":
        return (
          <strong key={key} className="font-semibold text-fg">
            {token.text}
          </strong>
        );
      case "em":
        return (
          <em key={key} className="italic">
            {token.text}
          </em>
        );
      case "code":
        return (
          <code
            key={key}
            className="rounded-inner bg-fill-regular px-1.5 py-0.5 font-mono text-label text-fg"
          >
            {token.text}
          </code>
        );
      case "link": {
        const mention = parseCollabMentionUrl(token.href);
        if (mention?.kind === "explainer") {
          return <ExplainerMentionChip key={key} targetId={mention.targetId} />;
        }
        return (
          <a
            key={key}
            href={token.href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent"
          >
            {token.label}
          </a>
        );
      }
    }
  });
}

function renderBlock(
  block: MarkdownBlock,
  index: number,
  imageOptions: {
    readonly serviceOrigin: string;
    readonly getToken: (() => Promise<string>) | undefined;
  },
): ReactNode {
  const key = `${block.kind}-${String(index)}`;
  switch (block.kind) {
    case "heading": {
      const headingClass =
        block.level === 1
          ? "m-0 text-title-lg font-semibold text-fg"
          : block.level === 2
            ? "m-0 text-title font-semibold text-fg"
            : "m-0 text-body-lg font-semibold text-fg";
      const Heading = `h${block.level}` as const;
      return (
        <Heading key={key} className={headingClass}>
          {renderInlineTokens(parseInlineMarkdown(block.text))}
        </Heading>
      );
    }
    case "paragraph":
      return (
        <p key={key} className="m-0 text-body-lg leading-5.5 text-fg">
          {renderInlineTokens(parseInlineMarkdown(block.text))}
        </p>
      );
    case "checklist":
      return (
        <ul key={key} data-type="taskList" className="m-0 flex list-none flex-col gap-1 p-0">
          {block.items.map((item, itemIdx) => (
            <li
              key={`chk-${String(itemIdx)}`}
              className="flex items-start gap-2 text-body-lg leading-5.5 text-fg"
            >
              <span
                role="img"
                aria-label={item.checked ? "Met" : "Not yet met"}
                className={cn(
                  "mt-0.75 grid size-4 flex-none place-items-center rounded-inner",
                  item.checked ? "bg-status-done text-fg-on-accent" : "border border-line-control",
                )}
              >
                {item.checked && (
                  <Check aria-hidden="true" className="size-2.5" strokeWidth={2.5} />
                )}
              </span>
              <span className="min-w-0 flex-1">
                {renderInlineTokens(parseInlineMarkdown(item.text))}
              </span>
            </li>
          ))}
        </ul>
      );
    case "unordered-list":
      return (
        <ul
          key={key}
          className="m-0 flex list-disc flex-col gap-1 pl-5 text-body-lg leading-5.5 text-fg"
        >
          {block.items.map((item, itemIdx) => (
            <li key={`ul-${String(itemIdx)}`}>{renderInlineTokens(parseInlineMarkdown(item))}</li>
          ))}
        </ul>
      );
    case "ordered-list":
      return (
        <ol
          key={key}
          className="m-0 flex list-decimal flex-col gap-1 pl-5 text-body-lg leading-5.5 text-fg"
        >
          {block.items.map((item, itemIdx) => (
            <li key={`ol-${String(itemIdx)}`}>{renderInlineTokens(parseInlineMarkdown(item))}</li>
          ))}
        </ol>
      );
    case "blockquote":
      return (
        <blockquote
          key={key}
          className="m-0 border-l-2 border-line-control pl-3 text-body-lg leading-5.5 text-fg-muted"
        >
          {renderInlineTokens(parseInlineMarkdown(block.text))}
        </blockquote>
      );
    case "code":
      return (
        <pre
          key={key}
          className="m-0 overflow-x-auto rounded-inner bg-fill-faint p-3 font-mono text-label leading-4.5 text-fg ring-1 ring-line-hair ring-inset"
        >
          <code>{block.code}</code>
        </pre>
      );
    case "image":
      return (
        <TaskAttachmentImage
          key={key}
          src={block.src}
          alt={block.alt}
          serviceOrigin={imageOptions.serviceOrigin}
          getToken={imageOptions.getToken}
        />
      );
  }
}

function MarkdownPreview({
  markdown,
  serviceOrigin = "",
  getToken,
  empty,
  answer,
}: {
  readonly markdown: string;
  readonly serviceOrigin?: string | undefined;
  readonly getToken?: (() => Promise<string>) | undefined;
  readonly empty?: ReactNode;
  readonly answer?: ChecklistAnswer | undefined;
}) {
  const blocks = parseMarkdownBlocks(markdown);
  if (blocks.length === 0) return empty;
  const isAnswered =
    answer !== undefined &&
    markdownChecklistStand(blocks, markdown, answer.findings) === "answered";
  const lists = blocks.flatMap((block, index) => (block.kind === "checklist" ? [index] : []));
  let answered = 0;
  return blocks.map((block, index) => {
    if (!isAnswered || block.kind !== "checklist")
      return renderBlock(block, index, { serviceOrigin, getToken });
    const first = answered;
    answered += block.items.length;
    return (
      <div key={`answered-${String(index)}`}>
        <TaskChecklist
          findings={answer.findings.slice(first, answered)}
          ticked={block.items.map(({ checked }) => checked)}
          renderWords={renderInlineMarkdown}
        />
        {index === lists.at(-1) && (
          <div className="mt-2">
            <CheckedBy answer={answer} />
          </div>
        )}
      </div>
    );
  });
}

/** The brief of a Project where it is read. */
export function BriefText(props: Parameters<typeof MarkdownPreview>[0]) {
  return (
    <div className="sigo-collab-editor sigo-brief-text">
      <div className="sigo-rich-text">
        <MarkdownPreview {...props} />
      </div>
    </div>
  );
}

export function TaskDescriptionSection({
  task,
  serviceOrigin,
  getToken,
  embedded = false,
  answer,
}: TaskDescriptionSectionProps) {
  const content = (
    <div className="sigo-collab-editor">
      <div className="sigo-rich-text">
        <MarkdownPreview
          markdown={task.descriptionMarkdown}
          answer={answer}
          serviceOrigin={serviceOrigin}
          getToken={getToken}
          empty={<p className="m-0 text-body text-fg-subtle">No description yet.</p>}
        />
      </div>
    </div>
  );

  if (embedded) return content;

  return (
    <section aria-label="Description" data-slot="task-description" className="relative">
      {content}
    </section>
  );
}
