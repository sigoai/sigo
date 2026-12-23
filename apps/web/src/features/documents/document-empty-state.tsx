import { Plus } from "lucide-react";

// Empty Workspace Documents state matching DeskWorkspaceDocuments `empty` (Decision 0077).

export interface DocumentEmptyStateProps {
  readonly workspaceName: string;
  readonly canMutate: boolean;
  readonly onCreateDocument: () => void;
}

export function DocumentEmptyState({
  workspaceName,
  canMutate,
  onCreateDocument,
}: DocumentEmptyStateProps) {
  return (
    <div
      data-slot="documents-empty-state"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3.5 px-10 pb-24 text-center"
    >
      <svg
        width="40"
        height="40"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="0.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="text-fg-subtle"
      >
        <path d="M4 1.75h5l3 3v9.5H4z" strokeDasharray="1.4 1.1" />
        <path d="M9 1.75v3h3" strokeDasharray="1.4 1.1" />
      </svg>
      <div className="flex max-w-105 flex-col gap-1.5">
        <h2 className="m-0 text-title font-semibold text-fg">
          No Documents in {workspaceName} yet
        </h2>
        <p className="m-0 text-body text-fg-muted">
          Keep plans, runbooks, and decisions here. Everyone in {workspaceName} edits them together,
          and the Bots added to {workspaceName} read them.
        </p>
      </div>
      {canMutate ? (
        <button
          type="button"
          data-slot="documents-empty-create"
          onClick={onCreateDocument}
          className="inline-flex h-8.5 cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-fill-primary pr-4 pl-3.5 text-body font-semibold text-fg-on-primary outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <Plus aria-hidden="true" className="size-3" strokeWidth={2} />
          <span>New Document</span>
        </button>
      ) : (
        <p className="m-0 text-label text-fg-subtle">Guests have read-only access to Documents.</p>
      )}
    </div>
  );
}
