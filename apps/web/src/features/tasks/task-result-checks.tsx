import type { TaskDeliveryCheck } from "@sigo/tasks/contract";
import {
  Check,
  ChevronRight,
  CircleMinus,
  GitPullRequest,
  SquareArrowOutUpRight,
} from "lucide-react";
import { useId, useState } from "react";

import { VerdictMark } from "../../ui/decision-card-marks.tsx";
import { cn } from "../../ui/index.ts";
import { readPullRequest, RESULT_ROW_CLASS } from "./task-result-words.ts";

/** What did not pass is always open and says so in a word. What passed is one line (decision 0273). */
export function TaskResultChecks({ checks }: { readonly checks: readonly TaskDeliveryCheck[] }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const passed = checks.filter(({ result }) => result === "passed");
  const others = checks.filter(({ result }) => result !== "passed");
  return (
    <>
      {others.length > 0 && (
        <ul aria-label="Checks that did not pass" className="m-0 list-none p-0">
          {others.map((check, index) => (
            <CheckRow key={`${String(index)}:${check.name}`} check={check} />
          ))}
        </ul>
      )}
      {passed.length > 0 && (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          onClick={() => setOpen(!open)}
          className={RESULT_ROW_CLASS}
        >
          <Check
            aria-hidden="true"
            className="size-4 flex-none text-status-done"
            strokeWidth={2.4}
          />
          {passed.length === 1 ? "1 check passed" : `${String(passed.length)} checks passed`}
          <ChevronRight
            aria-hidden="true"
            className={cn("size-2.5 flex-none text-fg-subtle", open && "rotate-90")}
            strokeWidth={2.7}
          />
        </button>
      )}
      {open && (
        <ul id={listId} aria-label="Checks that passed" className="m-0 list-none p-0">
          {passed.map((check, index) => (
            <CheckRow key={`${String(index)}:${check.name}`} check={check} />
          ))}
        </ul>
      )}
    </>
  );
}

/** A failed check has the neutral mark of `Not met`: red is for what needs you and for errors (rule A15). */
function CheckRow({ check: { name, result, url } }: { readonly check: TaskDeliveryCheck }) {
  const isPassed = result === "passed";
  return (
    <li className={cn("flex items-center gap-2.5", isPassed ? "min-h-7 pl-6.5" : "min-h-8")}>
      {result === "failed" && (
        <VerdictMark verdict="not_met" className="size-4 stroke-surface-card" />
      )}
      {result === "skipped" && (
        <CircleMinus
          aria-hidden="true"
          className="size-4 flex-none text-fg-subtle"
          strokeWidth={2.2}
        />
      )}
      <span className="min-w-0 flex-1 font-mono text-label wrap-anywhere">{name}</span>
      {!isPassed && (
        <span className="flex-none text-label font-medium">
          {result === "failed" ? "Failed" : "Skipped"}
        </span>
      )}
      {url && (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Open ${name}`}
          title={url}
          className="-mr-2 grid size-7 flex-none place-items-center rounded-capsule text-fg-muted outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <SquareArrowOutUpRight aria-hidden="true" className="size-3" strokeWidth={2.2} />
        </a>
      )}
    </li>
  );
}

export function PullRequestLink({ url }: { readonly url: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      title={url}
      className={RESULT_ROW_CLASS}
    >
      <GitPullRequest aria-hidden="true" className="size-4 flex-none text-fg-muted" />
      Pull request
      <span className="min-w-0 truncate text-fg-muted">{readPullRequest(url)}</span>
    </a>
  );
}
