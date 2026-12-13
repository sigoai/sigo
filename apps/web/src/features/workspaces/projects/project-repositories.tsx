import { projectRepositorySchema } from "@sigo/workspaces/contract";
import { ChevronUp, GitBranch, Plus, X } from "lucide-react";
import { useState } from "react";

import { Button } from "../../../ui/index.ts";
import { isTaskComposingKey } from "../../tasks/task-undo-stack.ts";

export function ProjectRepositories({
  value,
  suggestions,
  onChange,
}: {
  value: readonly string[];
  suggestions: readonly string[];
  onChange: (next: string[]) => void;
}) {
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const matches = suggestions
    .filter((repo) => !value.includes(repo) && repo.includes(draft.trim().toLowerCase()))
    .slice(0, 6);

  function add(input: string) {
    const parsed = projectRepositorySchema.safeParse(input);
    if (!parsed.success) {
      setError("Enter a repository Git remote.");
      return;
    }
    if (!value.includes(parsed.data)) {
      if (value.length >= 20) {
        setError("A Project can have up to 20 repositories.");
        return;
      }
      onChange([...value, parsed.data]);
    }
    setDraft("");
    setError("");
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline gap-x-2 text-label">
        <span className="font-medium text-fg-muted">Repositories</span>
        <span className="text-fg-subtle">Where Bots work on this Project's Tasks</span>
      </div>
      <div className="flex min-h-8 flex-wrap items-center gap-1 rounded-inner border border-line-control px-1.5 py-1">
        {value.map((repo, index) => (
          <div
            key={repo}
            className="inline-flex max-w-full items-center gap-1 rounded-capsule bg-fill-regular py-0.5 pl-2 text-caption"
          >
            <span className="truncate font-mono" title={repo}>
              {repo}
            </span>
            {index === 0 && <span className="text-fg-muted">Default</span>}
            {index > 0 && (
              <button
                type="button"
                aria-label={`Move ${repo} up`}
                className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-capsule hover:bg-fill-strong focus-visible:ring-2 focus-visible:ring-line-focus"
                onClick={() =>
                  onChange([
                    ...value.slice(0, index - 1),
                    repo,
                    ...value.slice(index - 1, index),
                    ...value.slice(index + 1),
                  ])
                }
              >
                <ChevronUp aria-hidden="true" className="size-3" />
              </button>
            )}
            <button
              type="button"
              aria-label={`Remove ${repo}`}
              className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-capsule hover:bg-fill-strong focus-visible:ring-2 focus-visible:ring-line-focus"
              onClick={() => onChange(value.filter((item) => item !== repo))}
            >
              <X aria-hidden="true" className="size-3" />
            </button>
          </div>
        ))}
        <input
          aria-label="Repository remote"
          aria-invalid={Boolean(error)}
          className="min-w-36 flex-1 rounded-inner bg-transparent px-1 py-0.5 font-mono text-caption outline-none placeholder:text-fg-subtle focus-visible:ring-1 focus-visible:ring-line-focus"
          placeholder={
            value.length === 0 ? "Paste a repository, like github.com/acme/pay" : "Add a repository"
          }
          value={draft}
          onFocus={() => setEditing(true)}
          onChange={(event) => {
            setDraft(event.target.value);
            setError("");
          }}
          onKeyDown={(event) => {
            if (
              event.key !== "Enter" ||
              event.metaKey ||
              event.ctrlKey ||
              isTaskComposingKey(event)
            )
              return;
            event.preventDefault();
            if (draft.trim()) add(draft);
          }}
        />
        {draft.trim() && (
          <Button
            type="button"
            variant="ghost"
            size="small"
            iconOnly
            aria-label="Add repository"
            onClick={() => add(draft)}
          >
            <Plus aria-hidden="true" />
          </Button>
        )}
      </div>
      {editing && matches.length > 0 && (
        <div
          role="group"
          aria-label="Repository suggestions"
          className="flex flex-col rounded-inner bg-surface-popover p-1 shadow-overlay ring-1 ring-line-overlay"
        >
          {matches.map((repo) => (
            <button
              key={repo}
              type="button"
              onClick={() => add(repo)}
              className="flex cursor-pointer items-center gap-2 rounded-inner px-2 py-1.5 text-left text-label hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus"
            >
              <GitBranch aria-hidden="true" className="size-3.5 text-fg-subtle" />
              <span className="truncate font-mono">{repo}</span>
            </button>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="m-0 text-label text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
