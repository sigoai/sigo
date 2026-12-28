import type { AccountEnvironments } from "@sigo/relay/contract";
import { useState } from "react";

import { Button, Skeleton } from "../../../ui/index.ts";
import type { ComputerInFront } from "../navigation/page-in-front.ts";
import { ComputerBranch } from "./computer-branch.tsx";

/** The computers of the account, as far as this browser may read them. */
export interface AccountComputers {
  readonly service: URL;
  /** Undefined until the account's list arrives. */
  readonly computers: AccountEnvironments["environments"] | undefined;
  /** Set while the list could not be loaded. */
  readonly onRetry: (() => void) | undefined;
  /** Computers that the person opened since this page was loaded. */
  readonly visited: readonly string[];
  /** Computers that this browser may read without asking them. */
  readonly trusted: readonly string[];
}

/** Every computer by its own name, with its Spaces (rule M3). */
export function Spaces({
  service,
  computers,
  onRetry,
  visited,
  trusted,
  inFront,
}: AccountComputers & { readonly inFront: ComputerInFront | undefined }) {
  /** What the person folded or unfolded; it wins over the default. */
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(new Map());
  if (!computers)
    return onRetry ? (
      <div role="alert" className="flex items-center gap-2 px-2.25 py-1 text-label text-fg-subtle">
        <span className="min-w-0 flex-1">Could not load your computers</span>
        <Button type="button" variant="secondary" size="small" onClick={onRetry}>
          Try again
        </Button>
      </div>
    ) : (
      <div
        role="status"
        aria-label="Loading your computers"
        className="flex h-6.5 items-center gap-2.25 pl-2.25"
      >
        <Skeleton className="size-4 flex-none rounded-inner" />
        <Skeleton className="h-2.5 w-24 rounded-capsule" />
      </div>
    );
  if (computers.length === 0)
    return <p className="m-0 px-2.25 py-1 text-label text-fg-subtle">No computers linked yet</p>;
  return (
    <div className="flex flex-col gap-1">
      {computers
        .toSorted((a, b) => a.name.localeCompare(b.name))
        .map((computer) => {
          const { id } = computer;
          const opened = visited.includes(id);
          // Reading an untrusted computer waits until the person opens it.
          const readable = opened || trusted.includes(id);
          const open = readable && (folds.get(id) ?? (opened || computers.length === 1));
          return (
            <ComputerBranch
              key={id}
              service={service}
              computer={computer}
              cloud={computer.origin?.kind === "cloud"}
              followed={opened || open}
              open={open}
              inFront={inFront?.environmentId === id ? inFront : undefined}
              onToggle={
                readable ? () => setFolds((current) => new Map(current).set(id, !open)) : undefined
              }
            />
          );
        })}
    </div>
  );
}
