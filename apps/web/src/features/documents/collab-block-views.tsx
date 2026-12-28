import {
  COLLAB_CALLOUT_VARIANTS,
  normalizeCalloutVariant,
  type CollabCalloutVariant,
} from "@sigo/collab/schema";
import { Extension, type AnyExtension, type Editor } from "@tiptap/core";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from "@tiptap/react";
import { AlertTriangle, Bookmark, Info, Lightbulb, OctagonAlert, Plus, Trash2 } from "lucide-react";
import { useState, type ComponentType } from "react";

import { cn } from "../../ui/index.ts";
import { withAuthenticatedCollabImages } from "../tasks/task-collab-image.tsx";
import {
  CODE_BLOCK_LANGUAGE_OPTIONS,
  createCollabCodeHighlightPlugin,
} from "./collab-code-highlight.ts";
import { MentionChipNodeView } from "./collab-mention-view.tsx";

// Shared Web NodeViews and table controls for the complete ADR-0069 block set:
// Toggle (collapsible even in read-only mode), Callout (5 GitHub alert variants),
// syntax-highlighted CodeBlock (`--syntax-*` tokens via `@sigo/code-view`), and Table row/column controls.

const CALLOUT_META: Readonly<
  Record<
    CollabCalloutVariant,
    {
      readonly label: string;
      readonly icon: ComponentType<{
        readonly className?: string;
        readonly "aria-hidden"?: boolean;
      }>;
      readonly iconClass: string;
    }
  >
> = {
  NOTE: { label: "Note", icon: Info, iconClass: "text-accent" },
  TIP: { label: "Tip", icon: Lightbulb, iconClass: "text-status-done" },
  IMPORTANT: { label: "Important", icon: Bookmark, iconClass: "text-accent" },
  WARNING: { label: "Warning", icon: AlertTriangle, iconClass: "text-status-attention" },
  CAUTION: { label: "Caution", icon: OctagonAlert, iconClass: "text-danger" },
};

/** The icon of a callout where its kind cannot be changed. */
export function CalloutIcon({ variant }: { readonly variant: CollabCalloutVariant }) {
  const { label, icon: Icon, iconClass } = CALLOUT_META[variant];
  return (
    <span
      role="img"
      aria-label={label}
      contentEditable={false}
      className={cn("sigo-collab-callout-icon", iconClass)}
    >
      <Icon aria-hidden className="size-4" />
    </span>
  );
}

function nextCalloutVariant(current: CollabCalloutVariant): CollabCalloutVariant {
  const index = COLLAB_CALLOUT_VARIANTS.indexOf(current);
  const next = COLLAB_CALLOUT_VARIANTS[(index + 1) % COLLAB_CALLOUT_VARIANTS.length];
  return next ?? "NOTE";
}

function ToggleNodeView(props: NodeViewProps) {
  const [open, setOpen] = useState(true);
  const blockId =
    typeof props.node.attrs["blockId"] === "string" ? props.node.attrs["blockId"] : undefined;

  return (
    <NodeViewWrapper
      as="div"
      data-slot="collab-toggle"
      data-open={open ? "true" : "false"}
      data-blockid={blockId}
      className="sigo-collab-toggle"
    >
      <button
        type="button"
        contentEditable={false}
        aria-expanded={open}
        aria-label={open ? "Collapse toggle" : "Expand toggle"}
        onClick={() => setOpen((prev) => !prev)}
        className="sigo-collab-toggle-trigger"
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 16 16"
          fill="currentColor"
          aria-hidden="true"
          className={cn("transition-transform", open && "rotate-90")}
        >
          <path d="M6 4l5 4-5 4z" />
        </svg>
      </button>
      <NodeViewContent className="sigo-collab-toggle-inner min-w-0 flex-1" />
    </NodeViewWrapper>
  );
}

function CalloutNodeView(props: NodeViewProps) {
  const variant = normalizeCalloutVariant(props.node.attrs["variant"]);
  const blockId =
    typeof props.node.attrs["blockId"] === "string" ? props.node.attrs["blockId"] : undefined;
  const meta = CALLOUT_META[variant];
  const Icon = meta.icon;
  const editable = props.editor.isEditable;

  return (
    <NodeViewWrapper
      as="div"
      data-slot="collab-callout"
      data-callout-variant={variant}
      data-blockid={blockId}
      className="sigo-collab-callout"
    >
      {editable ? (
        <button
          type="button"
          contentEditable={false}
          title={`Callout: ${meta.label} (click to switch type)`}
          aria-label={`Callout type: ${meta.label}`}
          onClick={() => props.updateAttributes({ variant: nextCalloutVariant(variant) })}
          className={cn("sigo-collab-callout-icon cursor-pointer", meta.iconClass)}
        >
          <Icon aria-hidden className="size-4" />
        </button>
      ) : (
        <CalloutIcon variant={variant} />
      )}
      <NodeViewContent className="sigo-collab-callout-body min-w-0 flex-1" />
    </NodeViewWrapper>
  );
}

function CodeBlockNodeView(props: NodeViewProps) {
  const rawLang = props.node.attrs["language"];
  const language = typeof rawLang === "string" ? rawLang : "";
  const blockId =
    typeof props.node.attrs["blockId"] === "string" ? props.node.attrs["blockId"] : undefined;
  const editable = props.editor.isEditable;
  const hasKnownOption = CODE_BLOCK_LANGUAGE_OPTIONS.some((opt) => opt.value === language);

  return (
    <NodeViewWrapper
      as="div"
      data-slot="collab-code-block"
      data-language={language || undefined}
      data-blockid={blockId}
      className="sigo-collab-code-block group relative"
    >
      {editable ? (
        <div
          contentEditable={false}
          className="sigo-collab-code-lang-bar pointer-events-auto absolute top-1.5 right-2 z-10 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100"
        >
          <select
            aria-label="Code language"
            value={language}
            onChange={(event) => props.updateAttributes({ language: event.target.value || null })}
            className="sigo-collab-code-lang-select"
          >
            {!hasKnownOption && language.length > 0 && <option value={language}>{language}</option>}
            {CODE_BLOCK_LANGUAGE_OPTIONS.map((option) => (
              <option key={option.value || "plain"} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      ) : language ? (
        <div
          contentEditable={false}
          className="sigo-collab-code-lang-bar pointer-events-none absolute top-1.5 right-2.5 z-10 opacity-0 transition-opacity group-hover:opacity-100"
        >
          <span className="font-mono text-label text-fg-subtle">{language}</span>
        </div>
      ) : null}
      <pre className="sigo-collab-code-pre">
        <NodeViewContent<"code"> as="code" />
      </pre>
    </NodeViewWrapper>
  );
}

export interface DocumentSurfaceAlertsProps {
  readonly sizeLimitWarning: string | null;
  readonly uploadError: string | null;
  readonly onDismissUploadError: () => void;
}

export function DocumentSurfaceAlerts({
  sizeLimitWarning,
  uploadError,
  onDismissUploadError,
}: DocumentSurfaceAlertsProps) {
  return (
    <>
      {sizeLimitWarning && (
        <div
          role="alert"
          data-slot="document-size-warning"
          className="mb-4 flex items-center gap-2 rounded-card bg-status-attention-dim px-3 py-2 text-label font-medium text-fg ring-1 ring-line-hair ring-inset"
        >
          <AlertTriangle aria-hidden="true" className="size-4 flex-none text-danger" />
          <span>{sizeLimitWarning}</span>
        </div>
      )}
      {uploadError && (
        <div
          role="alert"
          className="mb-4 flex items-center gap-2 rounded-card bg-status-attention-dim px-3 py-2 text-label font-medium text-fg ring-1 ring-line-hair ring-inset"
        >
          <AlertTriangle aria-hidden="true" className="size-4 flex-none text-danger" />
          <span className="min-w-0 flex-1">{uploadError}</span>
          <button
            type="button"
            onClick={onDismissUploadError}
            className="cursor-pointer rounded-capsule border-0 bg-transparent px-2 py-0.5 text-label font-medium text-fg-muted hover:bg-fill-regular hover:text-fg"
          >
            Dismiss
          </button>
        </div>
      )}
    </>
  );
}

export interface TableControlsToolbarProps {
  readonly editor: Editor | null;
  readonly readOnly: boolean;
}

/** Floating row/column controls shown when editing inside a table (no merged cells; ADR-0069). */
export function TableControlsToolbar({ editor, readOnly }: TableControlsToolbarProps) {
  if (readOnly || !editor || editor.isDestroyed || !editor.isActive("table")) {
    return null;
  }

  const buttonClass =
    "inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-inner border-0 bg-transparent px-2 text-label font-medium text-fg-muted hover:bg-fill-hover hover:text-fg";

  return (
    <div
      role="toolbar"
      aria-label="Table controls"
      data-slot="collab-table-controls"
      className="flex flex-wrap items-center gap-1 self-start rounded-card bg-surface-popover px-1.5 py-1 text-label text-fg-on-popover shadow-overlay ring-1 ring-line-overlay"
    >
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => editor.chain().focus().addRowAfter().run()}
        className={buttonClass}
      >
        <Plus aria-hidden="true" className="size-3" />
        Row
      </button>
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => editor.chain().focus().deleteRow().run()}
        className={buttonClass}
      >
        Delete row
      </button>
      <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-line-hair" />
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => editor.chain().focus().addColumnAfter().run()}
        className={buttonClass}
      >
        <Plus aria-hidden="true" className="size-3" />
        Column
      </button>
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => editor.chain().focus().deleteColumn().run()}
        className={buttonClass}
      >
        Delete column
      </button>
      <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-line-hair" />
      <button
        type="button"
        aria-label="Delete table"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => editor.chain().focus().deleteTable().run()}
        className="inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-inner border-0 bg-transparent px-2 text-label font-medium text-danger hover:bg-fill-hover"
      >
        <Trash2 aria-hidden="true" className="size-3" />
        Delete table
      </button>
    </div>
  );
}

const CollabCodeHighlightExtension = Extension.create({
  name: "sigoCollabCodeHighlight",
  addProseMirrorPlugins() {
    return [createCollabCodeHighlightPlugin()];
  },
});

/**
 * Enhances the shared `@sigo/collab` extensions with Web React NodeViews for authenticated
 * Workspace images, collapsible Toggles, variant Callouts, and Shiki syntax-highlighted CodeBlocks.
 */
export function withCollabBlockViews(
  extensions: readonly AnyExtension[],
  options: {
    readonly serviceOrigin: string;
    readonly getToken: (() => Promise<string>) | undefined;
  },
): AnyExtension[] {
  const withImages = withAuthenticatedCollabImages(extensions, options);
  const enhanced = withImages.map((ext) => {
    const extensible = ext as AnyExtension & {
      extend?: (config: Record<string, unknown>) => AnyExtension;
    };
    if (ext.name === "toggle" && extensible.extend) {
      return extensible.extend({
        addNodeView() {
          return ReactNodeViewRenderer(ToggleNodeView);
        },
      });
    }
    if (ext.name === "callout" && extensible.extend) {
      return extensible.extend({
        addNodeView() {
          return ReactNodeViewRenderer(CalloutNodeView);
        },
      });
    }
    if (ext.name === "codeBlock" && extensible.extend) {
      return extensible.extend({
        addNodeView() {
          return ReactNodeViewRenderer(CodeBlockNodeView);
        },
      });
    }
    if (ext.name === "mentionChip" && extensible.extend) {
      return extensible.extend({
        addNodeView() {
          return ReactNodeViewRenderer(MentionChipNodeView);
        },
      });
    }
    return ext;
  });
  return [...enhanced, CollabCodeHighlightExtension];
}
