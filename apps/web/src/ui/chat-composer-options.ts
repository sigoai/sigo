import type * as React from "react";

import type { AttachChatImage } from "./chat-composer-images.tsx";
import type { ListChatCommands, SearchChatFiles } from "./chat-composer-pickers.tsx";
import type { ChatSetting, SetChatSetting } from "./chat-composer-settings.tsx";
import type { ChatUsage } from "./chat-usage-ring.tsx";

/** A sent message the agent put back into its input: the stream's entry for it, and its text. */
export interface ChatHandBack {
  readonly id: string;
  readonly text: string;
}

/** What ChatThread asks of the composer from outside it. */
export interface ChatComposerHandle {
  /** Puts `/` at the start of the draft or `@` at the caret and focuses the field, so that menu opens. */
  openMenu: (key: "/" | "@") => void;
}

/** What the composer can do beyond typing; each part is left out when its callback is missing. */
export interface ChatComposerOptions {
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
  /**
   * The conversation the draft belongs to. With it, the draft (text, long pastes, uploaded images) outlives the composer
   * and comes back when a composer with the same key mounts, such as after switching tabs.
   */
  draftKey?: string | undefined;
  /** Starts with the `+` menu open, as the ChatComposer board's `plus` state draws it (Gallery). */
  plusMenuOpen?: boolean | undefined;
}

/** Props the composer uses from the surrounding thread (a waiting request, or a refused send reason). */
export interface ChatComposerSlotProps {
  onSend: (text: string) => void | Promise<boolean>;
  onTerminal?: (() => void) | undefined;
  /** A request waiting on the user, above the text field and a hairline (decision 0117). */
  question?: React.ReactNode;
  /** While set, sending is refused and this is the placeholder, such as `Pick an option to continue`. */
  refused?: string | undefined;
  ref?: React.Ref<ChatComposerHandle> | undefined;
}
