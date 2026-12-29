import { collabRevisionNameSchema, type CollabRevisionSummary } from "@sigo/collab/schema";
import type { WorkspaceMember } from "@sigo/workspaces/contract";
import { Pencil, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { Button, cn } from "../../../ui/index.ts";
import { useRequiredUpdate } from "../../tasks/use-required-update.ts";
import { versionAuthors, versionLabel, versionTime } from "./version-labels.ts";

type ListState = "ready" | "offline" | "update" | "failed" | "more-failed" | "loading" | "more";
type NameVersion = (id: string | null, name: string) => Promise<string | null>;
interface PanelProps {
  readonly onName: NameVersion | undefined;
  readonly versions: readonly CollabRevisionSummary[];
  readonly selected: string | null;
  readonly members: readonly WorkspaceMember[];
  readonly now: number;
  readonly current: { readonly at: number; readonly authorId: string | null };
  readonly state: ListState;
  readonly failureReason?: string | null;
  readonly narrow: boolean;
  readonly onSelect: (id: string | null) => void;
  readonly onRetry: () => void;
  readonly loadMore: (() => void) | undefined;
  readonly onClose: () => void;
}

export function EarlierVersions({
  versions,
  selected,
  members,
  now,
  current,
  state,
  failureReason,
  narrow,
  onName,
  onSelect,
  onRetry,
  loadMore,
  onClose,
}: PanelProps) {
  const panel = useRef<HTMLElement>(null);
  const [editing, edit] = useState<string | null | undefined>(undefined);
  // Keep a draft mounted if the connection drops during a save.
  const visible =
    editing !== undefined || state === "ready" || state === "more" || state === "more-failed";
  useEffect(() => {
    if (!visible) return;
    const frame = requestAnimationFrame(() =>
      panel.current
        ?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
        ?.focus({ preventScroll: true }),
    );
    return () => cancelAnimationFrame(frame);
  }, [visible]);
  return (
    <aside
      ref={panel}
      aria-label="Earlier versions"
      aria-busy={state === "loading" || state === "more"}
      className={cn(
        "flex w-64 max-w-full flex-none flex-col text-body leading-5 text-fg",
        narrow
          ? "absolute top-1 right-2 bottom-auto z-20 max-h-full rounded-card bg-surface-popover p-2 shadow-overlay"
          : "pt-2 pr-3",
      )}
    >
      <h2 className="m-0 mb-1 flex h-7.5 flex-none items-center justify-between pr-0.5 pl-2.5 text-body font-semibold">
        Earlier versions
        <button
          type="button"
          aria-label="Close earlier versions"
          aria-keyshortcuts="Escape"
          title="Close (Esc)"
          onClick={onClose}
          className="grid size-7 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-muted hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <X aria-hidden className="size-3" />
        </button>
      </h2>
      <div
        className="min-h-0 overflow-y-auto"
        onScroll={(e) => {
          const el = e.currentTarget;
          if (state === "ready" && el.scrollHeight - el.scrollTop - el.clientHeight < 160)
            loadMore?.();
        }}
      >
        {visible && (
          <ul aria-label="Versions, newest first" className="m-0 list-none p-0">
            {[null, ...versions].map((v, index) => {
              const id = v?.id ?? null;
              const pencil = onName && editing === undefined;
              const action = v?.name ? "Rename this version" : "Name this version";
              if (onName && editing === id)
                return (
                  <li key={id ?? "now"}>
                    <VersionName
                      initial={v?.name ?? ""}
                      save={(name) => onName(id, name)}
                      finish={(focus) => {
                        edit(undefined);
                        if (focus)
                          requestAnimationFrame(() =>
                            panel.current
                              ?.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")
                              .item(index)
                              ?.focus({ preventScroll: true }),
                          );
                      }}
                    />
                  </li>
                );
              const name = v ? versionLabel(v, now) : "Now";
              const author = members.find((m) => m.accountId === current.authorId)?.name ?? "";
              const who = v ? versionAuthors(v.editors, members) : { full: author, short: author };
              const when = versionTime(v?.createdAt ?? current.at, now);
              const by = (label: string) => [label, when.short].filter(Boolean).join(", ");
              return (
                <li key={id ?? "now"} className="group relative">
                  <button
                    type="button"
                    aria-pressed={selected === id}
                    title={[name, who.full, when.tooltip].filter(Boolean).join(", ")}
                    onClick={() => onSelect(id)}
                    onKeyDown={(e) => {
                      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
                      e.preventDefault();
                      const next = index + (e.key === "ArrowDown" ? 1 : -1);
                      if (next < 0 || next > versions.length) return;
                      panel.current
                        ?.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")
                        .item(next)
                        ?.focus();
                      if (!narrow) onSelect(versions[next - 1]?.id ?? null);
                    }}
                    className={cn(
                      "block h-12.5 w-full cursor-pointer rounded-row border-0 bg-transparent px-2.5 text-left text-body leading-5 text-fg hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset aria-pressed:bg-fill-selected",
                      pencil &&
                        "group-focus-within:pr-10 group-hover:bg-fill-hover group-hover:pr-10 aria-pressed:pr-10",
                    )}
                  >
                    <span className={cn("block truncate", v?.name && "font-semibold")}>{name}</span>
                    <span className="block truncate text-label leading-4 text-fg-subtle">
                      {by(who.short)}
                    </span>
                    {who.full !== who.short && <span className="sr-only">{who.full}</span>}
                  </button>
                  {pencil && (
                    <button
                      type="button"
                      aria-label={action}
                      title={action}
                      onClick={() => edit(id)}
                      className={cn(
                        "absolute top-2.75 right-1.5 grid size-7 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-muted hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus",
                        selected !== id &&
                          "invisible group-focus-within:visible group-hover:visible",
                      )}
                    >
                      <Pencil aria-hidden className="size-3.5" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {state === "ready" && !versions.length && (
          <Note>What was here before appears after a change.</Note>
        )}
        {state === "loading" && <Loading retry={onRetry} />}
        {state === "more" && <Note>Loading older versions...</Note>}
        {state === "update" && <Update />}
        {state === "offline" && (
          <Note title="Earlier versions need a connection">
            They appear by themselves when you are online again.
          </Note>
        )}
        {(state === "failed" || state === "more-failed") && (
          <Note
            title={
              state === "failed" ? "Earlier versions did not load" : "Older versions did not load"
            }
          >
            {failureReason ?? "Sigo could not reach the service. Check your connection."}
            <div>
              <Button type="button" onClick={onRetry}>
                Retry
              </Button>
            </div>
          </Note>
        )}
      </div>
    </aside>
  );
}
function Note({ title, children }: { readonly title?: string; readonly children: ReactNode }) {
  return (
    <div role="status" className="px-2.5 py-1.75 text-label leading-4.5 text-fg-muted">
      {title && <div className="text-body font-medium text-fg">{title}</div>}
      {children}
    </div>
  );
}
function Update() {
  const { action, progress } = useRequiredUpdate();
  return (
    <Note title="Update Sigo to see earlier versions">
      This version of Sigo can no longer open them. Your text is safe.
      <div>
        {progress}
        {action && (
          <Button type="button" onClick={action.run}>
            {action.label}
          </Button>
        )}
      </div>
    </Note>
  );
}
function Loading({ retry }: { readonly retry: () => void }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 10000);
    return () => clearTimeout(timer);
  }, []);
  return (
    <>
      <div role="status" aria-label="Loading earlier versions">
        {[1, 2, 3, 4, 5].map((n) => (
          <div key={n} className="flex h-12.5 flex-col gap-2.5 px-2.5 py-2.75">
            <span className="h-3 w-2/3 rounded-capsule bg-fill-faint" />
            <span className="h-2 w-1/2 rounded-capsule bg-fill-faint" />
          </div>
        ))}
      </div>
      {slow && (
        <Note title="This takes longer than usual">
          Your text is safe. You can go on writing.
          <Button type="button" onClick={retry}>
            Retry
          </Button>
        </Note>
      )}
    </>
  );
}

function VersionName({
  initial,
  save,
  finish,
}: {
  readonly initial: string;
  readonly save: (name: string) => Promise<string | null>;
  readonly finish: (focus: boolean) => void;
}) {
  const hint = useId();
  const field = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(initial);
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => field.current?.focus(), []);
  const parsed = collabRevisionNameSchema.safeParse(draft);
  const error = parsed.success ? failure : "Use up to 80 characters.";
  async function commit(focus: boolean) {
    if (!parsed.success || saving) return;
    if (parsed.data === initial) return finish(focus);
    setSaving(true);
    const message = await save(parsed.data);
    if (!field.current) return;
    if (!message) return finish(focus);
    setSaving(false);
    setFailure(message);
  }
  return (
    <div className="h-12.5 px-1 py-0.75">
      <input
        ref={field}
        aria-label="Name of this version"
        placeholder="Name this version"
        aria-invalid={!!error}
        aria-describedby={hint}
        value={draft}
        readOnly={saving}
        onChange={(event) => {
          setDraft(event.target.value);
          setFailure(null);
        }}
        onBlur={() => {
          if (!error) void commit(false);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          if (event.key !== "Escape" && event.key !== "Enter") return;
          event.preventDefault();
          if (saving) return;
          if (event.key === "Escape") finish(true);
          else void commit(true);
        }}
        className="block h-6.5 w-full rounded-inner border-0 bg-fill-faint px-1.5 text-body text-fg outline-none placeholder:text-fg-subtle focus:ring-2 focus:ring-line-focus"
      />
      <p
        id={hint}
        role={error ? "alert" : undefined}
        className={cn(
          "mx-1.5 mt-0.5 mb-0 text-label leading-4",
          error ? "text-danger" : "text-fg-subtle",
        )}
      >
        {error ?? (initial ? "\u21b5 saves, empty removes the name" : "\u21b5 saves, Esc cancels")}
      </p>
    </div>
  );
}
