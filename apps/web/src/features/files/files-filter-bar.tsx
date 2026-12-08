import { formatFilesFilterCount } from "@sigo/files/client";
import { useEffect, type KeyboardEvent, type RefObject } from "react";

// Repository-wide path filter input bar for the Files rail (Decision 0081, DeskFiles `files=filter`, SIGO-425).

export interface FilesFilterBarProps {
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly query: string;
  readonly loading: boolean;
  readonly totalMatches: number;
  readonly truncated: boolean;
  readonly onChangeQuery: (query: string) => void;
  readonly onClose: () => void;
  readonly onFocusTree?: (() => void) | undefined;
  readonly onSubmit?: (() => void) | undefined;
}

export function FilesFilterBar({
  inputRef,
  query,
  loading,
  totalMatches,
  truncated,
  onChangeQuery,
  onClose,
  onFocusTree,
  onSubmit,
}: FilesFilterBarProps) {
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [inputRef]);

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      onFocusTree?.();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      onSubmit?.();
    }
  }

  const hasQuery = query.trim().length > 0;
  const countText = !hasQuery
    ? ""
    : loading && totalMatches === 0
      ? "…"
      : formatFilesFilterCount(totalMatches, truncated);
  const countTitle =
    hasQuery && truncated
      ? `Showing first 2,000 of ${totalMatches.toLocaleString("en-US")} matching files`
      : undefined;

  return (
    <div className="files-filter-bar" data-slot="files-filter-bar">
      <svg
        width={14}
        height={14}
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.4}
        strokeLinecap="round"
        aria-hidden="true"
        className="files-filter-icon"
      >
        <circle cx="7" cy="7" r="4.2" />
        <path d="M10.2 10.2L13.5 13.5" />
      </svg>
      <label htmlFor="files-filter" className="sr-only">
        Filter files
      </label>
      <input
        ref={inputRef}
        id="files-filter"
        type="text"
        value={query}
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        className="files-filter-input"
        onChange={(event) => onChangeQuery(event.currentTarget.value)}
        onKeyDown={handleKeyDown}
      />
      {countText && (
        <span
          className="files-filter-count"
          data-slot="files-filter-count"
          title={countTitle}
          aria-live="polite"
        >
          {countText}
        </span>
      )}
    </div>
  );
}
