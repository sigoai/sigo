import { ArrowUp, AtSign, File, Folder, ImagePlus, Plus } from "lucide-react";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from "react";
import type * as React from "react";

import {
  CHAT_IMAGE_TYPES,
  ComposerImages,
  useComposerImages,
  type AttachChatImage,
} from "./chat-composer-images.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./dropdown-menu.tsx";
import { cn } from "./lib/utils.ts";

/**
 * A file or folder the `@` picker offers: `mention` is the text inserted after `@` (a folder's ends in `/`), `matches`
 * mark the typed part of `name`.
 */
interface ChatFileMatch {
  mention: string;
  folder?: true | undefined;
  name: string;
  dir: string;
  matches?: readonly (readonly [number, number])[] | undefined;
}

/** Files matching what follows `@`, best first; an empty query or one ending in `/` lists that folder. */
type SearchChatFiles = (query: string, signal: AbortSignal) => Promise<readonly ChatFileMatch[]>;

// `@` at the start or after a space, then the typed part up to the caret.
const MENTION = /(?:^|\s)@([^\s@]*)$/;
const SEARCH_DELAY_MS = 120;
// A paste this long stands in the draft as `[Pasted text #1 +42 lines]`, like Claude Code's own input, and goes out
// in full. shortcut: thresholds picked by feel, not taken from Claude Code; tune if they feel off.
const PASTE_COLLAPSE_CHARS = 800;
const PASTE_COLLAPSE_LINES = 10;
const PASTED = /\[Pasted text #(\d+)[^\]]*\]/g;

/** The draft's stand-in for a long paste. */
function pastedLabel(id: number, text: string): string {
  const lines = text.split("\n").length;
  return `[Pasted text #${id} ${lines > 1 ? `+${lines} lines` : `${text.length} chars`}]`;
}

/**
 * Two rows (decision 0097): images and the draft on top, a toolbar with `+`, status and Send below. `@` opens a file
 * picker above the box (decision 0090); the chosen file goes in as `@path` text, which is what the agent reads.
 * Pasted, dropped or picked images upload at once; Send waits for them, then puts their paths before the text.
 */
function ChatComposer({
  onSend,
  searchFiles,
  attachImage,
}: {
  onSend: (text: string) => void | Promise<boolean>;
  searchFiles?: SearchChatFiles | undefined;
  attachImage?: AttachChatImage | undefined;
}) {
  const [draft, setDraft] = useState("");
  const [caret, setCaret] = useState(0);
  const [found, setFound] = useState<{ query: string; files: readonly ChatFileMatch[] }>();
  const [selected, setSelected] = useState(0);
  // Where the mention the user closed with esc starts, so it stays closed while they keep typing.
  const [dismissed, setDismissed] = useState<number>();
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const nextCaret = useRef<number | undefined>(undefined);
  const listId = useId();
  const images = useComposerImages(attachImage);
  // Long pastes by number, while their stand-ins sit in the draft.
  const pastes = useRef(new Map<number, string>());

  const typed = searchFiles ? MENTION.exec(draft.slice(0, caret))?.[1] : undefined;
  const start = typed === undefined ? -1 : caret - typed.length - 1;
  // `@` alone already lists the agent's folder (decision 0090).
  const query = typed !== undefined && dismissed !== start ? typed : undefined;
  // Earlier search results stay up while a longer query is on its way, so the list does not blink per key; a folder's
  // listing is only ever shown for that folder.
  const searched = found && found.query !== "" && !found.query.endsWith("/");
  const current = query === found?.query || (searched && query?.startsWith(found.query));
  const files = found && current ? found.files : [];
  const open = files.length > 0;

  const search = useEffectEvent((text: string, signal: AbortSignal) => searchFiles?.(text, signal));
  useEffect(() => {
    if (query === undefined) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      search(query, controller.signal)?.then(
        (matches) => {
          if (controller.signal.aborted) return;
          setFound({ query, files: matches });
          setSelected(0);
        },
        // A search that fails or is cancelled just offers nothing; typing goes on.
        () => undefined,
      );
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  // Puts the caret after an inserted mention once React has written the new draft.
  useLayoutEffect(() => {
    if (nextCaret.current === undefined || !input.current) return;
    input.current.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = undefined;
  });

  function insert(file: ChatFileMatch) {
    // A folder stays open for the next part of the path; a file ends the mention.
    const inserted = file.folder ? `@${file.mention}` : `@${file.mention} `;
    setDraft(draft.slice(0, start) + inserted + draft.slice(caret));
    setCaret(start + inserted.length);
    nextCaret.current = start + inserted.length;
    setFound(undefined);
  }

  function send() {
    const typed = draft
      .trim()
      .replace(PASTED, (label, id) => pastes.current.get(Number(id)) ?? label);
    if (!typed && images.images.length === 0) return;
    pastes.current.clear();
    setDraft("");
    setCaret(0);
    const deliver = (text: string) => {
      if (!text) return;
      // A message that did not go out is not lost: it comes back for the user to send again or edit.
      void onSend(text)?.then((sent) => {
        if (!sent) setDraft((current) => current || text);
      });
    };
    if (images.images.length === 0) return deliver(typed);
    // Images still uploading hold the message back until they finish; their paths go before the text.
    void images.settle().then((paths) => deliver([...paths, typed].filter(Boolean).join(" ")));
  }

  /** `+` > Reference a file: an `@` at the caret, ready for the picker. */
  function mentionFile() {
    const before = draft.slice(0, caret);
    const at = before === "" || /\s$/.test(before) ? "@" : " @";
    setDraft(before + at + draft.slice(caret));
    setCaret(caret + at.length);
    nextCaret.current = caret + at.length;
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (open) {
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (step) {
        event.preventDefault();
        setSelected((selected + step + files.length) % files.length);
        return;
      }
      if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
        event.preventDefault();
        const file = files[selected];
        if (file) insert(file);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setDismissed(start);
        return;
      }
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    send();
  }

  const blank = !draft.trim() && images.images.length === 0;
  const status =
    images.uploading > 0
      ? `Uploading ${images.uploading} ${images.uploading === 1 ? "image" : "images"} · sends when it finishes`
      : "";
  return (
    <div
      data-slot="chat-composer"
      onDragOver={(event) => {
        if (attachImage && event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!images.add([...event.dataTransfer.files])) return;
        event.preventDefault();
        event.stopPropagation();
      }}
      className="relative mx-3 mt-2.5 mb-3 box-border flex flex-col gap-2 rounded-card bg-surface-popover px-2 pt-3 pb-2 shadow-rest ring-[0.5px] ring-line-hair"
    >
      {open && (
        <FilePicker
          id={listId}
          query={query ?? ""}
          files={files}
          selected={selected}
          onPick={insert}
        />
      )}
      <ComposerImages images={images.images} onRemove={images.remove} />
      <label className="flex px-2">
        <span className="sr-only">Message claude</span>
        <textarea
          ref={input}
          rows={1}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            setCaret(event.target.selectionStart);
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onPaste={(event) => {
            if (images.add([...event.clipboardData.files])) return event.preventDefault();
            const text = event.clipboardData.getData("text/plain");
            if (
              text.length <= PASTE_COLLAPSE_CHARS &&
              text.split("\n").length <= PASTE_COLLAPSE_LINES
            )
              return;
            event.preventDefault();
            const id = Math.max(0, ...pastes.current.keys()) + 1;
            pastes.current.set(id, text);
            const label = pastedLabel(id, text);
            const { selectionStart, selectionEnd } = event.currentTarget;
            setDraft(draft.slice(0, selectionStart) + label + draft.slice(selectionEnd));
            setCaret(selectionStart + label.length);
            nextCaret.current = selectionStart + label.length;
          }}
          onKeyDown={onKeyDown}
          aria-autocomplete={searchFiles ? "list" : undefined}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open ? `${listId}-${selected}` : undefined}
          placeholder="Message claude; sending takes control"
          className="field-sizing-content max-h-40 min-h-5 flex-1 resize-none border-0 bg-transparent p-0 text-body leading-5 text-fg outline-none placeholder:text-fg-subtle"
        />
      </label>
      <div className="flex h-8 items-center gap-2">
        {(attachImage || searchFiles) && (
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label="Add image or file"
              className="grid size-7 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-muted hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none data-[state=open]:bg-fill-hover"
            >
              <Plus aria-hidden="true" className="size-4" strokeWidth={1.6} />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              side="top"
              // Back to the draft, so typing goes on after a choice.
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                input.current?.focus();
              }}
            >
              {attachImage && (
                <DropdownMenuItem onSelect={() => picker.current?.click()}>
                  <ImagePlus aria-hidden="true" />
                  Attach image…
                </DropdownMenuItem>
              )}
              {searchFiles && (
                <DropdownMenuItem onSelect={mentionFile}>
                  <AtSign aria-hidden="true" />
                  Reference a file
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {attachImage && (
          <input
            ref={picker}
            type="file"
            accept={CHAT_IMAGE_TYPES}
            multiple
            hidden
            onChange={(event) => {
              images.add([...(event.target.files ?? [])]);
              event.target.value = "";
            }}
          />
        )}
        <span
          role="status"
          className="min-w-0 flex-1 truncate text-right text-caption leading-4 text-fg-subtle"
        >
          {status}
        </span>
        <button
          type="button"
          aria-label="Send"
          title="Send (⏎) · New line (⇧⏎)"
          disabled={blank}
          onClick={send}
          className={cn(
            "grid size-8 flex-none place-items-center rounded-capsule border-0 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-offset-2 focus-visible:ring-offset-surface-popover",
            blank
              ? "cursor-default bg-fill-regular text-fg-muted"
              : "cursor-pointer bg-fill-primary text-fg-on-primary hover:bg-fill-primary/90",
          )}
        >
          <ArrowUp aria-hidden="true" className="size-3.5" strokeWidth={1.9} />
        </button>
      </div>
    </div>
  );
}

/** The `@` picker above the composer: icon, name with the typed part emphasised, its folder on the right. */
function FilePicker({
  id,
  query,
  files,
  selected,
  onPick,
}: {
  id: string;
  query: string;
  files: readonly ChatFileMatch[];
  selected: number;
  onPick: (file: ChatFileMatch) => void;
}) {
  return (
    <div className="absolute bottom-full left-1 z-10 mb-0.5 box-border w-95 max-w-full rounded-card bg-surface-popover p-1 shadow-overlay ring-[0.5px] ring-line-hair">
      <div
        role="listbox"
        id={id}
        aria-label={query ? `Files matching ${query}` : "Files"}
        className="flex flex-col"
      >
        {files.map((file, index) => (
          <div
            key={file.mention}
            id={`${id}-${index}`}
            role="option"
            tabIndex={-1}
            aria-selected={index === selected}
            // Mouse down keeps focus in the draft, so typing goes on after the pick.
            onMouseDown={(event) => {
              event.preventDefault();
              onPick(file);
            }}
            className={cn(
              "flex h-8 cursor-pointer items-center gap-2 rounded-row px-2",
              index === selected && "bg-fill-selected",
            )}
          >
            {file.folder ? (
              <Folder
                aria-hidden="true"
                className="size-3.25 flex-none text-fg-muted"
                strokeWidth={1.4}
              />
            ) : (
              <File
                aria-hidden="true"
                className="size-3.25 flex-none text-fg-muted"
                strokeWidth={1.4}
              />
            )}
            <span className="max-w-3/5 flex-none truncate font-mono text-body-sm text-fg-muted">
              <MatchedName name={file.name} matches={file.matches} />
            </span>
            <span className="min-w-0 flex-1 truncate text-right text-caption text-fg-subtle">
              {file.dir}
            </span>
          </div>
        ))}
      </div>
      <div className="mt-1 flex h-6 items-center px-2 text-caption text-fg-subtle shadow-[inset_0_1px_0_var(--line-hair)]">
        ↑↓ Select · ⏎ Insert · esc Close
      </div>
    </div>
  );
}

function MatchedName({ name, matches }: Pick<ChatFileMatch, "name" | "matches">) {
  const parts: React.ReactNode[] = [];
  let at = 0;
  for (const [from, to] of matches ?? []) {
    if (from < at || to > name.length) continue;
    if (from > at) parts.push(name.slice(at, from));
    parts.push(
      <span key={from} className="font-medium text-fg">
        {name.slice(from, to)}
      </span>,
    );
    at = to;
  }
  parts.push(name.slice(at));
  return <>{parts}</>;
}

export { ChatComposer };
export type { ChatFileMatch, SearchChatFiles };
