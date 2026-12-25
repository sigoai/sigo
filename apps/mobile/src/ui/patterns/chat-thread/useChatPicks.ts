import type { ChatCommand } from "@sigo/daemon-protocol";
import type { ChatFileMatch, SearchChatFiles } from "@sigo/files/client";
import { useEffect, useEffectEvent, useState, type SetStateAction } from "react";

import type { ChatPick } from "./ChatPicker.tsx";

/** `@` and what follows it right before the caret, as in Claude Code's own input. */
const MENTION = /(?:^|\s)@([^\s@]*)$/;
const SEARCH_DELAY_MS = 120;
/** `/` and a word up to the caret at the very start: an agent reads a command only there. */
const COMMAND = /^\/\S*$/;
/** Commands the list shows at once; typing narrows them. */
const COMMAND_ROWS = 6;

/** What fits the word before the caret: files after `@`, the agent's commands after `/`. */
export function useChatPicks({
  value,
  setValue,
  searchFiles,
  readCommands,
}: {
  readonly value: string;
  readonly setValue: (next: SetStateAction<string>) => void;
  readonly searchFiles: SearchChatFiles | undefined;
  readonly readCommands: (() => Promise<readonly ChatCommand[]>) | undefined;
}) {
  const [caret, setCaret] = useState(0);
  /** Set once to put the caret after what was put in, then released to the input. */
  const [selection, setSelection] = useState<{ start: number; end: number }>();
  const before = value.slice(0, caret);
  const mention = searchFiles ? MENTION.exec(before)?.[1] : undefined;
  const files = useFiles(mention, searchFiles);
  const command = readCommands && COMMAND.test(before) ? before.toLowerCase() : undefined;
  const commands = useCommands(command !== undefined, readCommands);

  function put(start: number, inserted: string) {
    const end = start + inserted.length;
    setValue(value.slice(0, start) + inserted + value.slice(caret));
    setCaret(end);
    setSelection({ start: end, end });
  }

  let picks: readonly ChatPick[] = [];
  if (mention !== undefined)
    picks = files.map((file) => ({
      id: file.mention,
      name: file.name,
      line: file.dir,
      // A folder stays open for its contents; a file ends the mention.
      onPick: () => put(before.lastIndexOf("@") + 1, file.mention + (file.folder ? "" : " ")),
    }));
  else if (command !== undefined)
    picks = matching(commands, command).map(({ name, description, hint }) => ({
      id: name,
      name: hint === "" ? name : `${name} ${hint}`,
      line: description,
      onPick: () => put(0, `${name} `),
    }));

  return {
    label: mention === undefined ? ("Commands" as const) : ("Files" as const),
    picks,
    selection,
    onSelection(end: number) {
      setCaret(end);
      setSelection(undefined);
    },
  };
}

/** Commands that start with what is typed, then those that only have it in their name. */
function matching(commands: readonly ChatCommand[], typed: string): readonly ChatCommand[] {
  const word = typed.slice(1);
  const starts = commands.filter(({ name }) => name.toLowerCase().startsWith(typed));
  const has = commands.filter(
    (command) => !starts.includes(command) && command.name.toLowerCase().includes(word),
  );
  return [...starts, ...has].slice(0, COMMAND_ROWS);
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

function useCommands(
  listing: boolean,
  readCommands: (() => Promise<readonly ChatCommand[]>) | undefined,
): readonly ChatCommand[] {
  const [commands, setCommands] = useState<readonly ChatCommand[]>([]);
  const read = useEffectEvent(() => readCommands?.());
  useEffect(() => {
    if (!listing) return undefined;
    let shown = true;
    // A list that does not load offers nothing; typing goes on.
    void read()?.then(
      (listed) => shown && setCommands(listed),
      () => undefined,
    );
    return () => {
      shown = false;
    };
  }, [listing]);
  return commands;
}
