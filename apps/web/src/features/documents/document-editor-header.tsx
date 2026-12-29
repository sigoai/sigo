import type { WorkspaceDocumentListItem } from "@sigo/documents/contract";
import type { WorkspaceMember } from "@sigo/workspaces/contract";
import { MessageSquare, Check, ChevronRight, Copy } from "lucide-react";
import {
  Fragment,
  use,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type CSSProperties,
} from "react";

import {
  cn,
  Popover,
  PopoverTrigger,
  PopoverContent,
  OVERLAY_ITEM_BASE_CLASS,
} from "../../ui/index.ts";
import { copyTextToClipboard } from "../tasks/index.ts";
import { versionTime } from "../workspaces/versions/version-labels.ts";
import type { DocumentPresenceEntry } from "./document-presence.ts";
import { displayDocumentTitle } from "./document-tree-model.ts";
import { DocumentTreeButton } from "./document-tree.tsx";

// Document editor header matching DeskWorkspaceDocuments (Decision 0077, ADR-0069):
// parent breadcrumb, remote presence avatar stack ringed in caret colors, `Edited by`, and `Copy as Markdown`.

export interface DocumentEditorHeaderProps {
  readonly document: WorkspaceDocumentListItem;
  readonly breadcrumb: readonly WorkspaceDocumentListItem[];
  readonly members: readonly WorkspaceMember[];
  readonly remotePresence: readonly DocumentPresenceEntry[];
  readonly readOnly: boolean;
  readonly now: number;
  readonly onSelectDocument: (document: WorkspaceDocumentListItem) => void;
  readonly getMarkdown?: (() => string) | undefined;
  readonly onOpenVersions?: (() => void) | undefined;
  readonly showVersionsButton?: boolean;
  readonly comments?:
    | { controls?: ReactNode; count: number; open: boolean; toggle: () => void }
    | undefined;
  readonly clipboard?: { readonly writeText: (text: string) => Promise<void> } | undefined;
}

function presenceGroupLabel(entries: readonly DocumentPresenceEntry[]): string {
  const names = entries.map((entry) => entry.name);
  if (names.length === 1) return `${names[0]} is in this Document`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are in this Document`;
  return `${names.slice(0, -1).join(", ")}, and ${names.at(-1)} are in this Document`;
}

export function DocumentEditorHeader({
  document,
  breadcrumb,
  members,
  remotePresence,
  readOnly,
  now,
  onSelectDocument,
  getMarkdown,
  clipboard,
  onOpenVersions,
  showVersionsButton,
  comments,
}: DocumentEditorHeaderProps) {
  const treeButton = use(DocumentTreeButton);
  const [about, setAbout] = useState(false);
  const [copiedMarkdown, setCopiedMarkdown] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) clearTimeout(copiedTimerRef.current);
    };
  }, []);

  async function handleCopyMarkdown(): Promise<void> {
    if (!getMarkdown) return;
    const markdown = getMarkdown();
    try {
      const copied = clipboard
        ? await clipboard.writeText(markdown).then(() => true)
        : await copyTextToClipboard(markdown);
      if (!copied) return;
      setCopiedMarkdown(true);
      if (copiedTimerRef.current !== null) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => {
        copiedTimerRef.current = null;
        setCopiedMarkdown(false);
      }, 2_000);
    } catch {
      // Clipboard access may be denied in restricted browser contexts.
    }
  }

  const editorAccountId = document.lastEditedBy ?? document.createdBy;
  const editorMember = editorAccountId
    ? members.find((member) => member.accountId === editorAccountId)
    : undefined;
  const editorName = editorMember?.name?.trim() || "Member";
  const creatorName =
    members.find((member) => member.accountId === document.createdBy)?.name?.trim() || "Member";
  const editedAt = document.lastEditedAt ?? document.updatedAt;
  const relativeTime = versionTime(editedAt, now).short;
  const quiet =
    "h-7 min-w-0 cursor-pointer truncate rounded-capsule border-0 bg-transparent px-2.5 text-label text-fg-muted hover:bg-fill-regular hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus data-[state=open]:bg-fill-selected data-[state=open]:text-fg";

  return (
    <header
      data-slot="document-editor-header"
      className="flex h-11 flex-none items-center gap-1.5 pr-3 pl-5"
    >
      {treeButton ?? (
        <nav
          aria-label="Breadcrumb"
          className="flex min-w-0 items-center gap-1.5 text-body text-fg-muted"
        >
          {breadcrumb.map((item, index) => {
            const isCurrent = index === breadcrumb.length - 1;
            const label = displayDocumentTitle(item.title);
            return (
              <Fragment key={item.id}>
                {index > 0 && (
                  <ChevronRight
                    aria-hidden="true"
                    className="size-2.5 flex-none text-fg-subtle"
                    strokeWidth={1.8}
                  />
                )}
                {isCurrent ? (
                  <span aria-current="page" className="truncate font-medium text-fg">
                    {label}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => onSelectDocument(item)}
                    className="font-inherit cursor-pointer truncate rounded-inner border-0 bg-transparent px-1 py-0.5 text-inherit outline-none hover:bg-fill-regular hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
                  >
                    {label}
                  </button>
                )}
              </Fragment>
            );
          })}
        </nav>
      )}

      <span className="flex-1" />

      {comments?.controls}
      {readOnly && (
        <span
          data-slot="document-readonly-badge"
          className="inline-flex h-6 flex-none items-center rounded-capsule bg-fill-regular px-2.5 text-caption font-medium text-fg-muted"
        >
          Read-only
        </span>
      )}

      {remotePresence.length > 0 && (
        <div
          role="group"
          data-slot="document-presence-stack"
          aria-label={presenceGroupLabel(remotePresence)}
          className="flex items-center px-1.5"
        >
          {remotePresence.map((entry, index) => (
            <span
              key={entry.key}
              title={entry.name}
              data-slot="document-presence-avatar"
              data-presence-name={entry.name}
              aria-hidden="true"
              style={{ "--doc-presence-color": entry.color } as CSSProperties}
              className={cn(
                "sigo-doc-presence-avatar grid size-5.5 flex-none place-items-center rounded-capsule bg-fill-strong text-caption font-semibold text-fg",
                index > 0 && "ml-1.5",
              )}
            >
              {entry.initial}
            </span>
          ))}
        </div>
      )}

      {showVersionsButton && (
        <button type="button" className={quiet} onClick={onOpenVersions}>
          Earlier versions
        </button>
      )}
      {onOpenVersions && (
        <Popover open={about} onOpenChange={setAbout}>
          <PopoverTrigger asChild>
            <button type="button" data-slot="document-edited-by" className={quiet}>
              {editorName} wrote, {relativeTime}
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            sideOffset={6}
            className="w-64 text-body leading-4.5"
            aria-label="About this Document"
          >
            <div className="flex h-7 items-center gap-2 px-2">
              <span className="flex-1 whitespace-nowrap text-fg-muted">Created</span>
              <span className="truncate">
                {creatorName},{" "}
                {new Date(document.createdAt).toLocaleDateString("en-US", {
                  month: "short",
                  day: "numeric",
                })}
              </span>
            </div>
            <div className="flex h-7 items-center gap-2 px-2">
              <span className="flex-1 whitespace-nowrap text-fg-muted">Last change</span>
              <span className="truncate">
                {editorName}, {relativeTime}
              </span>
            </div>
            <div className="-mx-1 my-1 h-px bg-line-overlay-divider" />
            <button
              type="button"
              className={cn(
                OVERLAY_ITEM_BASE_CLASS,
                "w-full border-0 bg-transparent text-left hover:bg-fill-hover",
              )}
              onClick={() => {
                setAbout(false);
                onOpenVersions();
              }}
            >
              Earlier versions
            </button>
          </PopoverContent>
        </Popover>
      )}

      {comments && (
        <button
          type="button"
          className={cn(
            quiet,
            "inline-flex shrink-0 items-center gap-1",
            comments.open && "bg-fill-regular text-fg",
          )}
          aria-label={comments.count ? `Comments, ${comments.count} open` : "Comments"}
          aria-pressed={comments.open}
          onClick={comments.toggle}
        >
          <MessageSquare aria-hidden className="size-3.5" />
          {comments.count || null}
        </button>
      )}
      {getMarkdown && (
        <button
          type="button"
          data-slot="document-copy-markdown"
          data-copied={copiedMarkdown ? "true" : undefined}
          aria-label="Copy as Markdown"
          onClick={() => void handleCopyMarkdown()}
          className="inline-flex h-7 flex-none cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-transparent px-2.5 text-label font-medium text-fg-muted outline-none hover:bg-fill-regular hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          {copiedMarkdown ? (
            <Check aria-hidden="true" className="size-3.5 text-accent" strokeWidth={2} />
          ) : (
            <Copy aria-hidden="true" className="size-3.5" strokeWidth={1.6} />
          )}
          <span className="@max-3xl/doc:hidden">
            {copiedMarkdown ? "Copied" : "Copy as Markdown"}
          </span>
        </button>
      )}
    </header>
  );
}
