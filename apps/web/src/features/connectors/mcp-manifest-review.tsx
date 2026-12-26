import { reviewFields, type ApprovalField } from "@sigo/bots/contract";
import {
  revealHiddenCharacters,
  type ConnectorEffectClass,
  type McpFrozenManifest,
  type McpFrozenTool,
} from "@sigo/connectors/contract";
import { useId, useRef, useState, type ReactNode } from "react";

import { ApprovalFields, ShowFullTextButton } from "../../ui/approval-text.tsx";
import { Button } from "../../ui/index.ts";

/** One tool in a review, and the values that approving it lets the server use. */
export interface McpReviewTool {
  readonly name: string;
  readonly note: string;
  readonly fields: readonly ApprovalField[];
}

interface McpToolText {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly effect: ConnectorEffectClass;
}

/** The first review of a server: every tool with all that the model and Sigo take from it. */
export function reviewNewTools(tools: readonly McpToolText[]): readonly McpReviewTool[] {
  return tools.map((tool) => ({
    name: tool.name,
    note: effectText(tool.effect),
    fields: [descriptionField("Description", tool), schemaField("Input", tool)],
  }));
}

/** The review of a drift: what changed, as approved and as the server has it now. */
export function reviewDriftedTools(manifest: McpFrozenManifest): readonly McpReviewTool[] {
  return manifest.tools.filter((tool) => tool.drifted).map(reviewDriftedTool);
}

function reviewDriftedTool(tool: McpFrozenTool): McpReviewTool {
  const { name, liveDescription, liveInputSchema, liveEffect } = tool;
  if (
    tool.driftKind === "removed" ||
    liveDescription === undefined ||
    liveInputSchema === undefined
  ) {
    return { name, note: "The server no longer has this tool.", fields: [] };
  }
  const live = {
    name,
    description: liveDescription,
    inputSchema: liveInputSchema,
    effect: liveEffect ?? tool.effect,
  };
  const descriptionChanged = tool.description !== live.description;
  const schemaChanged = tool.schemaHash !== tool.liveSchemaHash;
  const effectChanged = tool.effect !== live.effect;
  // An older Host daemon does not name the kind, and stores the text of a new tool as both texts.
  const added =
    tool.driftKind === undefined
      ? !descriptionChanged && !schemaChanged && !effectChanged
      : tool.driftKind === "added";
  if (added) {
    const [review] = reviewNewTools([live]);
    return { name, note: `New tool. ${effectText(live.effect)}`, fields: review?.fields ?? [] };
  }
  return {
    name,
    note: effectChanged
      ? `Approved: ${effectText(tool.effect)} Now: ${effectText(live.effect)}`
      : effectText(live.effect),
    fields: [
      ...(descriptionChanged
        ? [
            descriptionField("Description, approved", tool),
            descriptionField("Description, now", live),
          ]
        : []),
      ...(schemaChanged
        ? [schemaField("Input, approved", tool), schemaField("Input, now", live)]
        : []),
    ],
  };
}

function effectText(effect: ConnectorEffectClass): string {
  return effect === "read"
    ? "The server says it only reads. The Bot uses it without asking you."
    : "It can change or send data. The Bot asks you before each use.";
}

function descriptionField(label: string, tool: Pick<McpToolText, "description">): ApprovalField {
  return { label, value: revealHiddenCharacters(tool.description) || "No description" };
}

function schemaField(label: string, tool: Pick<McpToolText, "inputSchema">): ApprovalField {
  return { label, value: revealHiddenCharacters(JSON.stringify(tool.inputSchema, null, 2)) };
}

/** The tools of a server for review. The button that approves them waits until all text was shown. */
export function McpManifestReview({
  tools,
  approveLabel,
  approveIcon,
  approveSlot,
  pending,
  onApprove,
}: {
  readonly tools: readonly McpReviewTool[];
  readonly approveLabel: string;
  readonly approveIcon: ReactNode;
  readonly approveSlot: string;
  readonly pending: boolean;
  readonly onApprove: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const reasonId = useId();
  const [opened, setOpened] = useState(false);
  const reviews = tools.map((tool) => ({ tool, review: reviewFields(tool.fields, opened) }));
  const closed = reviews.find(({ review }) => review.state === "closed")?.review;

  return (
    <div
      ref={root}
      role="group"
      aria-label="Tools to review"
      tabIndex={-1}
      className="flex flex-col gap-2 outline-none"
    >
      {reviews.map(({ tool, review }) => (
        <div
          key={tool.name}
          data-slot="mcp-preview-tool"
          className="flex flex-col gap-1.5 rounded-inner bg-surface-card-dim px-2 py-1.5"
        >
          <span className="font-mono text-caption font-medium break-all text-fg">
            {revealHiddenCharacters(tool.name)}
          </span>
          <span className="text-caption text-fg-muted">{tool.note}</span>
          <ApprovalFields fields={review.fields} />
        </div>
      ))}
      {closed?.state === "closed" && (
        <>
          <ShowFullTextButton
            onClick={() => {
              setOpened(true);
              // The button goes away; the focus stays with the text it opened.
              root.current?.focus();
            }}
          />
          <p id={reasonId} className="m-0 text-caption text-fg-muted">
            {closed.reason}
          </p>
        </>
      )}
      <Button
        type="button"
        size="small"
        variant="primary"
        disabled={pending || closed !== undefined}
        aria-describedby={closed === undefined ? undefined : reasonId}
        data-slot={approveSlot}
        onClick={onApprove}
      >
        {approveIcon}
        <span>{approveLabel}</span>
      </Button>
    </div>
  );
}
