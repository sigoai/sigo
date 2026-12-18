import type { TaskStatusRow } from "@sigo/tasks/contract";
import { useEffect, useRef } from "react";

import { StatusPicker } from "../../ui/index.ts";

export function StatusDeletePicker({
  statuses,
  source,
  allowedStatusIds,
  why,
  onSelect,
  onEscape,
}: {
  readonly statuses: readonly TaskStatusRow[];
  readonly source: {
    readonly id: string;
    readonly name: string;
    readonly taskCount: number;
    readonly roles: readonly string[];
  };
  readonly allowedStatusIds: readonly string[];
  readonly why?: string | undefined;
  readonly onSelect: (status: TaskStatusRow) => void;
  readonly onEscape: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // The menu returns focus to its trigger after closing, so focus the field once that settles.
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, []);
  return (
    <StatusPicker
      mode="delete"
      statuses={statuses}
      source={source}
      allowedStatusIds={allowedStatusIds}
      why={why}
      onSelect={onSelect}
      onEscape={onEscape}
      inputRef={inputRef}
    />
  );
}
