import type { TaskStatusRow } from "@sigo/tasks/contract";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";

import { cn } from "./lib/utils.ts";
import {
  buildStatusPickerModel,
  defaultStatusPickerPlaceholder,
  statusPickerCopy,
  statusPickerDialogLabel,
  toHighlightKey,
  type StatusPickerMode,
  type StatusPickerSource,
} from "./status-picker-model.ts";
import { StatusPickerCheckMark, StatusPickerRow } from "./status-picker-parts.tsx";

import "./styles/status-picker.css";

export type { StatusPickerMode, StatusPickerSource } from "./status-picker-model.ts";

export interface StatusPickerProps {
  readonly statuses: readonly TaskStatusRow[];
  readonly mode?: StatusPickerMode | undefined;
  readonly placeholder?: string | undefined;
  /** Current status shown with the trailing check in menu and role modes. */
  readonly currentId?: string | null | undefined;
  /** Selected status ids in filter mode. */
  readonly selectedIds?: readonly string[] | undefined;
  /** Task counts per live status id, used by filter rows and category options. */
  readonly counts?: ReadonlyMap<string, number> | undefined;
  /** Restricts the offered statuses, for example a role's allowed categories. */
  readonly keep?: ((status: TaskStatusRow) => boolean) | undefined;
  readonly allowedStatusIds?: readonly string[] | undefined;
  readonly why?: string | undefined;
  readonly source?: StatusPickerSource | undefined;
  /** Delete outcome line override; defaults from `source` and the highlighted status. */
  readonly outcome?: string | ((active: TaskStatusRow | undefined) => string) | undefined;
  readonly onSelect?: ((status: TaskStatusRow) => void) | undefined;
  readonly onSelectedIdsChange?: ((statusIds: readonly string[]) => void) | undefined;
  readonly onEscape?: (() => void) | undefined;
  readonly onManageStatuses?: (() => void) | undefined;
  readonly showFooter?: boolean | undefined;
  readonly initialQuery?: string | undefined;
  readonly initialHighlightId?: string | undefined;
  readonly inputRef?: RefObject<HTMLInputElement | null> | undefined;
  readonly dialogLabel?: string | undefined;
  readonly className?: string | undefined;
}

function isComposingKey(event: KeyboardEvent<HTMLElement>): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

export function StatusPicker({
  statuses,
  mode = "menu",
  placeholder,
  currentId,
  selectedIds,
  counts,
  keep,
  allowedStatusIds,
  why,
  source,
  outcome,
  onSelect,
  onSelectedIdsChange,
  onEscape,
  onManageStatuses,
  showFooter,
  initialQuery,
  initialHighlightId,
  inputRef,
  dialogLabel,
  className,
}: StatusPickerProps) {
  const multi = mode === "filter";
  const listId = useId();
  const aboutId = useId();
  const baseId = useId();
  const fallbackInputRef = useRef<HTMLInputElement>(null);
  const input = inputRef ?? fallbackInputRef;
  const listRef = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const [query, setQuery] = useState(initialQuery ?? "");
  const [activeKey, setActiveKey] = useState<string | null>(() =>
    initialHighlightId === undefined ? null : toHighlightKey(initialHighlightId),
  );

  useEffect(() => {
    input.current?.focus();
  }, [input]);

  const { sections, navigable } = buildStatusPickerModel({
    statuses,
    mode,
    currentId,
    selectedIds,
    counts,
    keep,
    allowedStatusIds,
    query,
  });
  const keys = navigable.map((option) => option.key);
  const fallbackKey =
    !multi && currentId !== undefined && currentId !== null ? "status:" + currentId : undefined;
  const resolvedActiveKey =
    activeKey !== null && keys.includes(activeKey)
      ? activeKey
      : fallbackKey !== undefined && keys.includes(fallbackKey)
        ? fallbackKey
        : keys[0];
  const activeOption = navigable.find((option) => option.key === resolvedActiveKey);
  const activeStatus =
    activeOption === undefined
      ? undefined
      : activeOption.kind === "status"
        ? activeOption.status
        : activeOption.firstStatus;
  const sourceTaskCount =
    source === undefined
      ? 0
      : source.id === undefined
        ? (source.taskCount ?? 0)
        : (counts?.get(source.id) ?? source.taskCount ?? 0);
  const placeholderText = defaultStatusPickerPlaceholder({
    mode,
    placeholder,
    source,
    sourceTaskCount,
  });
  const label = statusPickerDialogLabel({
    mode,
    dialogLabel,
    source,
    placeholder: placeholderText,
  });
  const { outcomeText, aboutText } = statusPickerCopy({
    mode,
    source,
    sourceTaskCount,
    activeStatus,
    outcome,
  });
  const footerVisible =
    mode === "menu" &&
    (showFooter === true || (showFooter !== false && onManageStatuses !== undefined));
  const optionDomId = (key: string) => baseId + "-" + key.replaceAll(/[^A-Za-z0-9_-]/g, "-");

  function clearSearch() {
    setQuery("");
    setActiveKey(null);
    if (listRef.current) listRef.current.scrollTop = 0;
    input.current?.focus();
  }

  function changeQuery(next: string) {
    setQuery(next);
    setActiveKey(null);
    if (listRef.current) listRef.current.scrollTop = 0;
  }

  function toggleStatus(statusId: string) {
    const current = [...(selectedIds ?? [])];
    const index = current.indexOf(statusId);
    if (index >= 0) current.splice(index, 1);
    else current.push(statusId);
    onSelectedIdsChange?.(current);
  }

  function toggleCategory(categoryStatuses: readonly TaskStatusRow[]) {
    const current = [...(selectedIds ?? [])];
    const ids = categoryStatuses.map((status) => status.id);
    const allSelected = ids.length > 0 && ids.every((id) => current.includes(id));
    if (allSelected) {
      onSelectedIdsChange?.(current.filter((id) => !ids.includes(id)));
    } else {
      onSelectedIdsChange?.([...current, ...ids.filter((id) => !current.includes(id))]);
    }
  }

  function choose(option: (typeof navigable)[number]) {
    if (option.kind === "category") {
      if (multi) toggleCategory(option.statuses);
      return;
    }
    if (multi) toggleStatus(option.status.id);
    else onSelect?.(option.status);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (composing.current || isComposingKey(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onEscape?.();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (activeOption !== undefined) choose(activeOption);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (navigable.length === 0) return;
      const currentIndex =
        activeOption === undefined
          ? -1
          : navigable.findIndex((option) => option.key === activeOption.key);
      const nextIndex =
        event.key === "ArrowDown"
          ? Math.min(currentIndex + 1, navigable.length - 1)
          : currentIndex === -1
            ? navigable.length - 1
            : Math.max(currentIndex - 1, 0);
      const next = navigable[nextIndex];
      if (next !== undefined) {
        setActiveKey(next.key);
        document.getElementById(optionDomId(next.key))?.scrollIntoView?.({ block: "nearest" });
      }
    }
  }

  return (
    <div
      role="dialog"
      aria-label={label}
      data-slot="status-picker"
      data-mode={mode}
      className={cn("status-picker-panel", className)}
    >
      <div className="status-picker-field">
        <div className="status-picker-combobox">
          <input
            ref={input}
            type="text"
            role="combobox"
            aria-label={placeholderText}
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={
              activeOption === undefined ? undefined : optionDomId(activeOption.key)
            }
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            value={query}
            onChange={(event) => changeQuery(event.currentTarget.value)}
            onKeyDown={handleKeyDown}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            className="status-picker-input"
          />
          <div aria-hidden="true" className="status-picker-visual">
            <span className="status-picker-query">{query}</span>
            <span className="status-picker-caret" />
            {!query && <span className="status-picker-placeholder">{placeholderText}</span>}
          </div>
        </div>
        {mode === "menu" && !query && (
          <kbd aria-hidden="true" className="status-picker-keycap">
            S
          </kbd>
        )}
        {query && (
          <button
            type="button"
            aria-label="Clear search"
            className="status-picker-clear"
            onMouseDown={(event) => event.preventDefault()}
            onClick={clearSearch}
          >
            <svg
              width="9"
              height="9"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
            </svg>
          </button>
        )}
      </div>

      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label="Statuses"
        aria-multiselectable={multi ? "true" : undefined}
        className="status-picker-list"
      >
        {sections.map((section) => (
          <div key={section.category} role="group" aria-label={section.label}>
            {section.option !== undefined ? (
              <div
                id={optionDomId(section.option.key)}
                role="option"
                tabIndex={-1}
                aria-checked={section.option.isOn}
                aria-label={section.option.aria}
                data-active={resolvedActiveKey === section.option.key ? "true" : undefined}
                data-category-option={section.category}
                onMouseEnter={() => setActiveKey(section.option?.key ?? null)}
                onFocus={() => setActiveKey(section.option?.key ?? null)}
                onMouseDown={(event) => event.preventDefault()}
                onKeyDown={handleKeyDown}
                onClick={() => {
                  if (section.option !== undefined) choose(section.option);
                }}
                className="status-picker-row"
              >
                <span
                  aria-hidden="true"
                  className="status-picker-mark"
                  data-on={section.option.isOn ? "true" : undefined}
                >
                  {section.option.isOn && <StatusPickerCheckMark />}
                </span>
                <span className="status-picker-category-name">{section.label}</span>
                <span className="status-picker-count" data-count={String(section.option.count)} />
              </div>
            ) : (
              <div className="status-picker-heading">{section.label}</div>
            )}
            {section.rows.map((row) => (
              <StatusPickerRow
                key={row.key}
                row={row}
                multi={multi}
                active={resolvedActiveKey === row.key}
                aboutId={aboutId}
                domId={optionDomId(row.key)}
                statuses={statuses}
                onActivate={() => setActiveKey(row.key)}
                onChoose={() => choose(row)}
                onKeyDown={handleKeyDown}
              />
            ))}
          </div>
        ))}
      </div>

      {why && <p className="status-picker-why">{why}</p>}

      <div id={aboutId} className="status-picker-about">
        <span className="status-picker-about-text">
          {outcomeText && <span className="status-picker-outcome">{outcomeText}</span>}
          {aboutText}
        </span>
      </div>

      {footerVisible && (
        <div className="status-picker-footer">
          <button
            type="button"
            className="status-picker-footer-button"
            onClick={() => onManageStatuses?.()}
          >
            <span aria-hidden="true" className="status-picker-footer-icon">
              <svg
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="8" cy="8" r="5.75" strokeDasharray="2.2 1.6" />
                <path d="M8 5.5v5M5.5 8h5" />
              </svg>
            </span>
            {"Manage statuses\u2026"}
          </button>
        </div>
      )}
    </div>
  );
}
