import { ArrowUp, AtSign, ImagePlus, Plus, Square } from "lucide-react";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from "react";
import type * as React from "react";

import {
  CHAT_IMAGE_TYPES,
  ComposerImages,
  useComposerImages,
  type AttachChatImage,
} from "./chat-composer-images.tsx";
import {
  CommandPicker,
  FilePicker,
  useCommandMenu,
  type ChatFileMatch,
  type ListChatCommands,
  type SearchChatFiles,
} from "./chat-composer-pickers.tsx";
import {
  ChatSettingMenus,
  type ChatSetting,
  type SetChatSetting,
} from "./chat-composer-settings.tsx";
import { ChatUsageRing, type ChatUsage } from "./chat-usage-ring.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./dropdown-menu.tsx";
import { cn } from "./lib/utils.ts";
import { Spinner } from "./spinner.tsx";

// `@` at the start or after a space, then the typed part up to the caret.
const MENTION = /(?:^|\s)@([^\s@]*)$/;
const SEARCH_DELAY_MS = 120;
/** Elements in the composer box that keep their own press: everything else focuses the text. */
const COMPOSER_CONTROLS =
  "button, a, input, textarea, select, label, [role='listbox'], [role='menu'], [role='option']";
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

/** The Send slot's 32px capsule, shared by Send and Stop. */
const SLOT =
  "grid size-8 flex-none place-items-center rounded-capsule border-0 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-offset-2 focus-visible:ring-offset-surface-popover";

/** What the composer can do beyond typing; each part is left out when its callback is missing. */
/** A sent message the agent put back into its input: the stream's entry for it, and its text. */
interface ChatHandBack {
  readonly id: string;
  readonly text: string;
}

interface ChatComposerOptions {
  /** The agent the draft goes to, named in the box (default `claude`). */
  agentName?: string | undefined;
  /** Files for the `@` picker; without it, `@` is plain text. */
  searchFiles?: SearchChatFiles | undefined;
  /** Uploads an image pasted, dropped or picked into the composer; without it, images are not taken. */
  attachImage?: AttachChatImage | undefined;
  /** Why this agent takes no images: the `+` menu shows Attach image greyed out with it. */
  imagesRefused?: string | undefined;
  /** The agent's commands for the `/` menu; without it, `/` is plain text. */
  listCommands?: ListChatCommands | undefined;
  /**
   * Stops the agent's turn; given while it works, an empty draft shows Stop in the Send slot (decision 0108). Resolves
   * with the message the agent handed back when Stop came before its answer, which goes back into the draft (decision
   * 0119 §8).
   */
  onStop?: (() => Promise<ChatHandBack | undefined>) | undefined;
  /**
   * The agent's settings, one selector each in the row under the box (decisions 0109, 0114, 0119); with `onSetting` to
   * switch them. While the agent works (`onStop` given) they wait until it is idle.
   */
  settings?: readonly ChatSetting[] | undefined;
  onSetting?: SetChatSetting | undefined;
  /** The agent's limits as it last reported them: a ring at the end of the row under the box (decision 0119, ADR-0053). */
  usage?: ChatUsage | undefined;
  /**
   * What the agent suggests sending next (decision 0127): the empty field shows it in place of its placeholder, and Tab
   * takes it into the draft, as in Claude Code's own input.
   */
  suggestion?: string | undefined;
}

/**
 * A one-row box (decision 0119): `+`, the draft, then Send (or Stop); images and an open question sit above the row
 * inside the box. Under the box, unframed, the agent's settings on the left and its usage ring on the right, with
 * status text such as an upload before the ring. `@` opens a file picker above the box (decision 0090); the chosen file
 * goes in as `@path` text, which is what the agent reads. `/` at the start opens the agent's commands, as in Claude
 * Code's own input; one that opens a dialog switches to the terminal through `onTerminal`. Pasted, dropped or picked
 * images upload at once; Send waits for them, then puts their paths before the text.
 */
function ChatComposer({
  agentName = "claude",
  onSend,
  onTerminal,
  searchFiles,
  attachImage,
  imagesRefused,
  listCommands,
  onStop,
  settings,
  onSetting,
  usage,
  suggestion,
  question,
  refused,
}: ChatComposerOptions & {
  onSend: (text: string) => void | Promise<boolean>;
  onTerminal?: (() => void) | undefined;
  /** A request waiting on the user, above the text field and a hairline (decision 0117). */
  question?: React.ReactNode;
  /** While set, sending is refused and this is the placeholder, such as `Pick an option to continue`. */
  refused?: string | undefined;
}) {
  const [draft, setDraft] = useState("");
  const [stopping, setStopping] = useState(false);
  const [caret, setCaret] = useState(0);
  const [found, setFound] = useState<{ query: string; files: readonly ChatFileMatch[] }>();
  const [selected, setSelected] = useState(0);
  // Where the mention the user closed with esc starts, so it stays closed while they keep typing.
  const [dismissed, setDismissed] = useState<number>();
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const nextCaret = useRef<number | undefined>(undefined);
  const listId = useId();
  const suggestionHint = useId();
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
  const commandMenu = useCommandMenu(listCommands, draft, caret);
  const commands = commandMenu.matches;
  const menu = commands.length > 0 ? "commands" : files.length > 0 ? "files" : undefined;
  const rows = menu === "commands" ? commands.length : files.length;
  const active = Math.min(selected, rows - 1);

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

  function deliver(text: string) {
    if (!text) return;
    // A message that did not go out is not lost: it comes back for the user to send again or edit.
    void onSend(text)?.then((sent) => {
      if (!sent) setDraft((current) => current || text);
    });
  }

  function send() {
    if (refused) return;
    const typed = draft
      .trim()
      .replace(PASTED, (label, id) => pastes.current.get(Number(id)) ?? label);
    if (!typed && images.images.length === 0) return;
    pastes.current.clear();
    setDraft("");
    setCaret(0);
    if (images.images.length === 0) return deliver(typed);
    // Images still uploading hold the message back until they finish; their paths go before the text.
    void images.settle().then((paths) => deliver([...paths, typed].filter(Boolean).join(" ")));
  }

  function stop() {
    if (!onStop || stopping) return;
    setStopping(true);
    void onStop()
      .then((back) => {
        // Ahead of anything typed since, on its own line, as the agent holds it.
        if (back) setDraft((current) => (current ? `${back.text}\n${current}` : back.text));
      })
      .finally(() => setStopping(false));
  }

  /** Enter on a command runs it at once, like Claude Code; one that opens a dialog brings the terminal up for it. */
  function runCommand(name: string, terminal: boolean) {
    setDraft("");
    setCaret(0);
    deliver(`/${name}`);
    if (terminal) onTerminal?.();
  }

  /** Tab completes the command, so arguments can follow. */
  function completeCommand(name: string) {
    const completed = `/${name} `;
    setDraft(completed + draft.slice(caret));
    setCaret(completed.length);
    nextCaret.current = completed.length;
  }

  function pick(row: number, how: "run" | "complete") {
    const command = menu === "commands" ? commands[row] : undefined;
    // A command that takes input completes on Enter too, so the input can follow.
    if (command && how === "run" && !command.hint)
      return runCommand(command.name, command.terminal === true);
    if (command) return completeCommand(command.name);
    const file = files[row];
    if (file) insert(file);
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
    if (menu) {
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (step) {
        event.preventDefault();
        setSelected((active + step + rows) % rows);
        return;
      }
      if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
        event.preventDefault();
        pick(active, event.key === "Tab" ? "complete" : "run");
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (menu === "commands") commandMenu.close();
        else setDismissed(start);
        return;
      }
    }
    if (event.key === "Tab" && !event.shiftKey && suggestion && !draft && !refused) {
      event.preventDefault();
      setDraft(suggestion);
      setCaret(suggestion.length);
      nextCaret.current = suggestion.length;
      return;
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
  const focusDraft = (event: Event) => {
    event.preventDefault();
    input.current?.focus();
  };
  const plus = (attachImage || imagesRefused || searchFiles) && (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Add image or file"
        className="my-0.5 grid size-7 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-muted hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none data-[state=open]:bg-fill-hover"
      >
        <Plus aria-hidden="true" className="size-4" strokeWidth={1.6} />
      </DropdownMenuTrigger>
      {/* Back to the draft, so typing goes on after a choice. */}
      <DropdownMenuContent align="start" side="top" onCloseAutoFocus={focusDraft}>
        {attachImage && !imagesRefused && (
          <DropdownMenuItem onSelect={() => picker.current?.click()}>
            <ImagePlus aria-hidden="true" />
            Attach image…
          </DropdownMenuItem>
        )}
        {imagesRefused && (
          <DropdownMenuItem disabled className="items-start">
            <ImagePlus aria-hidden="true" />
            <span className="flex flex-col">
              Attach image…
              <span className="text-caption text-fg-subtle">{imagesRefused}</span>
            </span>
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
  );
  const slot =
    onStop && blank ? (
      // While the agent works, an empty draft has nothing to send: the slot stops the turn instead (0108).
      <button
        type="button"
        aria-label={stopping ? "Stopping" : "Stop"}
        title="Stop the agent's turn"
        disabled={stopping}
        onClick={stop}
        className={cn(
          SLOT,
          "cursor-pointer bg-fill-primary text-fg-on-primary hover:bg-fill-primary/90 disabled:cursor-default",
        )}
      >
        {stopping ? (
          <Spinner className="size-3.5" />
        ) : (
          <Square aria-hidden="true" className="size-3" fill="currentColor" strokeWidth={0} />
        )}
      </button>
    ) : (
      <button
        type="button"
        aria-label="Send"
        title="Send (⏎) · New line (⇧⏎)"
        disabled={blank || refused !== undefined}
        onClick={send}
        className={cn(
          SLOT,
          blank || refused
            ? "cursor-default bg-fill-regular text-fg-muted"
            : "cursor-pointer bg-fill-primary text-fg-on-primary hover:bg-fill-primary/90",
        )}
      >
        <ArrowUp aria-hidden="true" className="size-3.5" strokeWidth={1.9} />
      </button>
    );
  const shownSettings = settings && onSetting && settings.length > 0;
  return (
    <div data-slot="chat-composer" className="mx-3 mt-2.5 mb-1.5 flex flex-col gap-1.5">
      <div
        data-slot="chat-composer-box"
        // A press anywhere in the box that is not a control focuses the text (0114); the field keyboard users reach is the textarea itself.
        onMouseDown={(event) => {
          if (!(event.target instanceof Element) || event.target.closest(COMPOSER_CONTROLS)) return;
          event.preventDefault();
          input.current?.focus();
        }}
        onDragOver={(event) => {
          if (attachImage && event.dataTransfer.types.includes("Files")) event.preventDefault();
        }}
        onDrop={(event) => {
          if (!images.add([...event.dataTransfer.files])) return;
          event.preventDefault();
          event.stopPropagation();
        }}
        className="relative box-border flex flex-col gap-2 rounded-card bg-surface-popover p-1.5 shadow-rest ring-[0.5px] ring-line-hair"
      >
        {menu === "commands" && (
          <CommandPicker
            id={listId}
            commands={commands}
            selected={active}
            onPick={(command) => runCommand(command.name, command.terminal === true)}
          />
        )}
        {menu === "files" && (
          <FilePicker
            id={listId}
            query={query ?? ""}
            files={files}
            selected={active}
            onPick={insert}
          />
        )}
        {question && (
          <div className="px-0.5 pt-1.5 pb-2.5 shadow-[inset_0_-1px_0_var(--line-hair)]">
            {question}
          </div>
        )}
        <ComposerImages images={images.images} onRemove={images.remove} />
        {/* One row: `+` and Send stay on the draft's last line as it grows (decision 0119). */}
        <div className="flex items-end gap-1">
          {plus}
          <label className="flex min-w-0 flex-1 px-1 py-1.25">
            <span className="sr-only">Message {agentName}</span>
            <textarea
              ref={input}
              rows={1}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                setCaret(event.target.selectionStart);
                setSelected(0);
                if (!event.target.value.startsWith("/")) commandMenu.reset();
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
              aria-autocomplete={searchFiles || listCommands ? "list" : undefined}
              aria-controls={menu ? listId : undefined}
              aria-activedescendant={menu ? `${listId}-${active}` : undefined}
              placeholder={refused ?? suggestion ?? `Message ${agentName}`}
              aria-describedby={suggestion && !refused && !draft ? suggestionHint : undefined}
              className="field-sizing-content max-h-44 min-h-5.5 flex-1 resize-none border-0 bg-transparent p-0 text-body-lg leading-5.5 text-fg outline-none placeholder:text-fg-subtle"
            />
          </label>
          {suggestion && (
            <span id={suggestionHint} className="sr-only">
              Press Tab to use the suggestion
            </span>
          )}
          {slot}
        </div>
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
      </div>
      {/* Under the box, unframed: the agent's settings, status text, and its usage (decision 0119). */}
      <div className="flex h-7 items-center gap-0.5">
        {shownSettings && (
          <ChatSettingMenus
            settings={settings}
            onSetting={onSetting}
            onMore={(command) => runCommand(command, true)}
            // `onStop` is given exactly while the agent works (0108); its settings wait until it is idle (0114).
            busy={onStop !== undefined}
            agentName={agentName}
            onCloseAutoFocus={focusDraft}
          />
        )}
        <span
          role="status"
          className="min-w-0 flex-1 truncate pr-1 text-right text-caption leading-4 text-fg-subtle tabular-nums"
        >
          {status}
        </span>
        {usage && usage.windows.length > 0 && <ChatUsageRing usage={usage} />}
      </div>
    </div>
  );
}

export { ChatComposer };
export type { ChatComposerOptions, ChatHandBack };
