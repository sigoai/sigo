import type { ChatTerminal } from "@sigo/conversations/client";
import type { ChatFileMatch, SearchChatFiles } from "@sigo/files/client";
import { useEffect, useEffectEvent, useState, type SetStateAction } from "react";

import type { ChatPick } from "./ChatPicker.tsx";
import { useChatCommands } from "./useChatCommands.ts";

/** `@` and what follows it right before the caret, as in Claude Code's own input. */
const MENTION = /(?:^|\s)@([^\s@]*)$/;
const SEARCH_DELAY_MS = 120;

/** What fits the word before the caret: files after `@`, the agent's commands and skills after `/` or `$`. */
export function useChatPicks({
  value,
  setValue,
  searchFiles,
  chat,
  commandsOf,
  onRun,
}: {
  readonly value: string;
  readonly setValue: (next: SetStateAction<string>) => void;
  readonly searchFiles: SearchChatFiles | undefined;
  readonly chat: ChatTerminal | undefined;
  /** The agent and the folder whose commands and skills these are. */
  readonly commandsOf: string;
  readonly onRun: ((command: string) => void) | undefined;
}) {
  // Until the field tells where the caret is, it is at the end: a kept draft comes after the first render.
  const [told, setCaret] = useState<number>();
  const caret = told ?? value.length;
  /** Set once to put the caret after what was put in, then released to the input. */
  const [selection, setSelection] = useState<{ start: number; end: number }>();
  const before = value.slice(0, caret);
  const mention = searchFiles ? MENTION.exec(before)?.[1] : undefined;
  const files = useFiles(mention, searchFiles);

  function write(draft: string, end: number) {
    setValue(draft);
    setCaret(end);
    setSelection({ start: end, end });
  }

  const commands = useChatCommands({
    value,
    caret,
    chat,
    owner: commandsOf,
    onWrite: write,
    onRun,
  });
  const picks: readonly ChatPick[] = files.map((file) => ({
    id: file.mention,
    name: file.name,
    line: file.dir,
    // A folder stays open for its contents; a file ends the mention.
    onPick() {
      const put =
        value.slice(0, before.lastIndexOf("@") + 1) + file.mention + (file.folder ? "" : " ");
      write(put + value.slice(caret), put.length);
    },
  }));

  return {
    files: picks,
    commands,
    selection,
    onSelection(end: number) {
      setCaret(end);
      setSelection(undefined);
    },
  };
}

function useFiles(
  query: string | undefined,
  searchFiles: SearchChatFiles | undefined,
): readonly ChatFileMatch[] {
  const [found, setFound] = useState<{ query: string; files: readonly ChatFileMatch[] }>();
  const search = useEffectEvent((typed: string, signal: AbortSignal) =>
    searchFiles?.(typed, signal),
  );
  useEffect(() => {
    if (query === undefined) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void search(query, controller.signal)?.then(
        (files) => {
          if (!controller.signal.aborted) setFound({ query, files });
        },
        // A failed search offers nothing; typing on searches again.
        () => undefined,
      );
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);
  return query !== undefined && found?.query === query ? found.files : [];
}
