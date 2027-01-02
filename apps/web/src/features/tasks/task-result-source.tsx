import type { TaskDeliveryChangedFile, TaskDeliverySource } from "@sigo/tasks/contract";
import { ChevronRight, File } from "lucide-react";
import { useState } from "react";

import { cn } from "../../ui/index.ts";
import { RESULT_ROW_CLASS } from "./task-result-words.ts";

const KIND_LABELS = { added: "New", modified: "", deleted: "Deleted", renamed: "Renamed" } as const;

/** What Sigo read itself where the agent worked. It is more than a claim, and less than the changes. */
export function TaskResultSource({
  source,
  environmentName,
}: {
  readonly source: TaskDeliverySource;
  readonly environmentName: string;
}) {
  const [open, setOpen] = useState(false);
  if (source.kind !== "recorded")
    return (
      <p className="m-0 mt-1.5 text-fg-muted">
        {source.kind === "no_repository"
          ? "Nothing: the agent did not work in a Git repository."
          : "Nothing: Sigo could not read where the agent worked."}
      </p>
    );
  const { branch, commit, uncommitted, files, totalFiles, added, removed } = source;
  const unnamed = totalFiles - files.length;
  const count =
    totalFiles === 0
      ? "No changed files"
      : totalFiles === 1
        ? "1 changed file"
        : `${String(totalFiles)} changed files`;
  const where = (
    <span className="min-w-0 wrap-anywhere text-fg-muted">
      {branch === null ? "No branch" : <Mono>{branch}</Mono>}
      {commit !== null && <> at {<Mono title={commit}>{commit.slice(0, 7)}</Mono>}</>}
      {uncommitted && ", and changes that are not committed"}
    </span>
  );
  const row = (
    <>
      <File aria-hidden="true" className="size-4 flex-none text-fg-muted" strokeWidth={1.8} />
      <span className="flex-none">{count}</span>
      <LineCounts added={added} removed={removed} />
      {where}
    </>
  );
  return (
    <>
      {totalFiles === 0 ? (
        <p className="m-0 mt-0.5 flex min-h-8 items-center gap-2.5">{row}</p>
      ) : (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={cn(RESULT_ROW_CLASS, "mt-0.5 py-1.5 tabular-nums")}
        >
          {row}
          <ChevronRight
            aria-hidden="true"
            className={cn("size-2.5 flex-none text-fg-subtle", open && "rotate-90")}
            strokeWidth={2.7}
          />
        </button>
      )}
      {open && totalFiles > 0 && (
        <>
          <ul
            aria-label="Changed files"
            className="m-0 list-none p-0 pl-6.5 text-label tabular-nums"
          >
            {files.map((file) => (
              <ChangedFile key={file.path} file={file} />
            ))}
          </ul>
          <p className="m-0 mt-1.5 pl-6.5 text-label leading-4 text-fg-subtle">
            {unnamed > 0 && `And ${String(unnamed)} more. `}
            The changes themselves stay on {environmentName}.
          </p>
        </>
      )}
    </>
  );
}

function Mono({ title, children }: { readonly title?: string; readonly children: string }) {
  return (
    <span title={title} className="font-mono text-label">
      {children}
    </span>
  );
}

function LineCounts({
  added = 0,
  removed = 0,
}: Pick<TaskDeliveryChangedFile, "added" | "removed">) {
  return (
    <>
      {added > 0 && <span className="text-fg-diff-added">+{added}</span>}
      {removed > 0 && <span className="text-fg-diff-removed">{`\u2212${String(removed)}`}</span>}
    </>
  );
}

function ChangedFile({ file }: { readonly file: TaskDeliveryChangedFile }) {
  const { path, previousPath, kind, added, removed } = file;
  return (
    <li className="flex min-h-6.5 items-center gap-2.5">
      <span
        title={previousPath && `Was ${previousPath}`}
        className="min-w-0 flex-1 font-mono wrap-anywhere"
      >
        {path}
      </span>
      {KIND_LABELS[kind] && <span className="flex-none text-fg-subtle">{KIND_LABELS[kind]}</span>}
      <LineCounts added={added} removed={removed} />
    </li>
  );
}
