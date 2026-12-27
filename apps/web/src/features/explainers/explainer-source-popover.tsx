import type {
  ExplainerSourceChange,
  ExplainerSourceComparison,
  ExplainerVersion,
  FollowUp,
} from "@sigo/explainers/contract";
import type { FilesFileDiffReply } from "@sigo/files/client";
import { GitBranch } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { ChangeCounts, FileDiffView } from "../../ui/code/file-diff-view.tsx";
import { Button, Popover, PopoverContent, PopoverTrigger } from "../../ui/index.ts";
import type { useExplainerAccess } from "./explainer-availability.ts";
import { ExplainerCodeCheckAction } from "./explainer-code-check.tsx";
import { explainerShortDate } from "./explainer-deletion.tsx";
import { useSourceComparison } from "./use-source-comparison.ts";

const comparisonDate = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

export function sourceCountLabel(changed: number): string {
  return changed === 0
    ? "No source changes"
    : `${changed} source ${changed === 1 ? "file" : "files"} changed`;
}

function SourceChangesTitle({ comparison }: { comparison: ExplainerSourceComparison }) {
  const count = comparison.changes.length;
  return count
    ? `${count} of ${comparison.total} source files changed`
    : `No changes in the ${comparison.total} listed ${comparison.total === 1 ? "file" : "files"}`;
}

function SourceFileRow({ file, onSelect }: { file: ExplainerSourceChange; onSelect: () => void }) {
  const note =
    file.kind === "deleted"
      ? "Deleted"
      : file.kind === "renamed"
        ? "Renamed"
        : file.kind === "typeChanged"
          ? "File type changed"
          : null;
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-label={`View differences for ${file.path}`}
        className="flex w-full items-baseline justify-between gap-3 rounded-row px-1 py-1 text-start text-label hover:bg-fill-regular"
      >
        <span className="min-w-0 font-mono break-all">
          {file.path}
          {file.newPath && (
            <span className="block text-fg-muted">
              {"\u2192"} {file.newPath}
            </span>
          )}
        </span>
        {note ? (
          <span className="shrink-0 text-fg-muted">{note}</span>
        ) : file.added !== null && file.removed !== null ? (
          <ChangeCounts added={file.added} removed={file.removed} />
        ) : (
          <span className="shrink-0 text-fg-muted">Line counts unavailable</span>
        )}
      </button>
    </li>
  );
}

type LoadDiff = ReturnType<typeof useSourceComparison>["loadDiff"];

function SourceFileDiff({
  file,
  comparison,
  loadDiff,
}: {
  file: ExplainerSourceChange;
  comparison: ExplainerSourceComparison;
  loadDiff: LoadDiff;
}) {
  const [diff, setDiff] = useState<FilesFileDiffReply>();
  const [failure, setFailure] = useState<string>();
  const load = useEffectEvent((signal: AbortSignal) => loadDiff(file.path, comparison, signal));
  useEffect(() => {
    const abort = new AbortController();
    void load(abort.signal).then(
      (reply) => {
        if (!abort.signal.aborted) setDiff(reply);
      },
      (error: unknown) => {
        if (abort.signal.aborted) return;
        setFailure(
          error instanceof Error && error.message === "limit_exceeded"
            ? "The file is too large to show its differences."
            : "These differences are unavailable on your online Computers.",
        );
      },
    );
    return () => abort.abort();
  }, []);
  if (failure)
    return (
      <p role="status" className="text-label leading-4.5 text-fg-muted">
        {failure}
      </p>
    );
  if (!diff)
    return (
      <p role="status" className="text-label leading-4.5 text-fg-muted">
        Reading the differences…
      </p>
    );
  if (!diff.meta.binary && !diff.meta.oversized && !diff.hunks.length)
    return (
      <p className="text-label leading-4.5 text-fg-muted">
        No text lines changed in this comparison.
      </p>
    );
  return (
    <div className="ring-hairline flex max-h-[40vh] flex-col overflow-hidden rounded-inner ring-line-hair">
      <FileDiffView
        path={file.newPath ?? file.path}
        ariaLabel={`Differences for ${file.path}`}
        diff={diff}
      />
    </div>
  );
}

export function ExplainerSourcePopover({
  access,
  version,
  offline,
  latestCheckedAt,
  latestCheckedCommit,
  activeCodeCheck,
  onCodeCheckStarted,
}: {
  access: ReturnType<typeof useExplainerAccess>;
  version: ExplainerVersion;
  offline: boolean;
  latestCheckedAt?: number | undefined;
  latestCheckedCommit?: string | undefined;
  activeCodeCheck?: FollowUp | undefined;
  onCodeCheckStarted?: (() => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState<{
    comparison: ExplainerSourceComparison;
    file: ExplainerSourceChange;
  }>();
  const {
    comparison,
    checkedAt: polledCheckedAt,
    checkedCommit: polledCheckedCommit,
    issue,
    pending,
    loadDiff,
  } = useSourceComparison(access, version, offline);
  const repository = version.origin?.repository;
  const hasSources = Boolean(repository?.sourceFiles?.length);
  const count = comparison?.changes.length;
  const checkedAt =
    latestCheckedAt !== undefined && latestCheckedAt >= (polledCheckedAt ?? 0)
      ? latestCheckedAt
      : polledCheckedAt;
  const checkedCommit =
    latestCheckedAt !== undefined && latestCheckedAt >= (polledCheckedAt ?? 0)
      ? (latestCheckedCommit ?? polledCheckedCommit)
      : polledCheckedCommit;
  const isChecked =
    checkedAt !== undefined &&
    (!checkedCommit ||
      !comparison ||
      comparison.targetCommit === checkedCommit ||
      comparison.changes.length === 0);
  const label = isChecked
    ? `Checked on ${explainerShortDate(checkedAt)}`
    : !hasSources
      ? "No source files"
      : count !== undefined
        ? sourceCountLabel(count)
        : "Sources not compared";

  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        if (!value) setSelection(undefined);
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="ghost" type="button" size="small" className="shrink-0">
          <GitBranch className="size-3.5" aria-hidden="true" />
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="Source files"
        className="w-100 max-w-[calc(100vw-2rem)] p-4"
      >
        {selection ? (
          <div className="space-y-3">
            <Button
              variant="ghost"
              size="small"
              type="button"
              onClick={() => setSelection(undefined)}
            >
              Back to source files
            </Button>
            <h2 className="text-body font-semibold break-all">{selection.file.path}</h2>
            <SourceFileDiff
              key={`${selection.comparison.targetCommit}:${selection.file.path}`}
              file={selection.file}
              comparison={selection.comparison}
              loadDiff={loadDiff}
            />
          </div>
        ) : !hasSources ? (
          <>
            <h2 className="text-body font-semibold">No source files listed</h2>
            <p className="mt-1 text-label leading-4.5 text-fg-muted">
              The agent did not say which files this page relies on, so Sigo cannot tell when they
              change.
            </p>
            <p className="mt-1 text-label leading-4.5 text-fg-muted">
              Published {comparisonDate.format(version.publishedAt)}.
            </p>
            {isChecked && (
              <p className="mt-1 text-label leading-4.5 font-medium text-fg">
                Checked on {explainerShortDate(checkedAt)}.
              </p>
            )}
            <ExplainerCodeCheckAction
              access={access}
              version={version}
              primary={false}
              offline={offline}
              activeCheck={activeCodeCheck}
              onStarted={() => {
                setOpen(false);
                onCodeCheckStarted?.();
              }}
            />
          </>
        ) : (
          <>
            <h2 className="text-body font-semibold">
              {comparison ? (
                <SourceChangesTitle comparison={comparison} />
              ) : (
                "Source files not compared"
              )}
            </h2>
            {comparison && (
              <p className="mt-1 text-label leading-4.5 text-fg-muted">
                Since commit {comparison.baselineCommit.slice(0, 7)}. Compared with the locally
                known {comparison.branch} branch on {comparisonDate.format(comparison.comparedAt)}.
              </p>
            )}
            {isChecked && (
              <p className="mt-1 text-label leading-4.5 font-medium text-fg">
                Checked on {explainerShortDate(checkedAt)}.
              </p>
            )}
            {pending && (
              <p role="status" className="mt-1 text-label leading-4.5 text-fg-muted">
                Comparing source files
              </p>
            )}
            {issue && !pending && (
              <p className="mt-1 text-label leading-4.5 text-fg-muted">{issue}</p>
            )}
            {comparison && comparison.changes.length > 0 && (
              <>
                <ul
                  className="mt-3 max-h-[40vh] space-y-1 overflow-auto"
                  aria-label="Changed source files"
                >
                  {comparison.changes.map((file) => (
                    <SourceFileRow
                      key={file.path}
                      file={file}
                      onSelect={() => setSelection({ comparison, file })}
                    />
                  ))}
                </ul>
                <Button
                  variant="secondary"
                  size="small"
                  type="button"
                  className="mt-3"
                  onClick={() => {
                    const file = comparison.changes[0];
                    if (file) setSelection({ comparison, file });
                  }}
                >
                  View differences
                </Button>
              </>
            )}
            <ExplainerCodeCheckAction
              access={access}
              version={version}
              primary={Boolean(comparison && comparison.changes.length > 0 && !isChecked)}
              offline={offline}
              activeCheck={activeCodeCheck}
              onStarted={() => {
                setOpen(false);
                onCodeCheckStarted?.();
              }}
            />
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
