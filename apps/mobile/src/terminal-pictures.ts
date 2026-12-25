import { createKeyedStore, type KeyedStore } from "@sigo/state";
import type { AccessScopeCleanup, RemoteAccessScope } from "@sigo/state/react";
import type { TerminalImageType } from "@sigo/terminals/contract";

import type { TerminalDraftAccessPort, TerminalDraftTarget } from "./terminal-drafts.ts";
import {
  inputPaneKey,
  normalizeScope,
  normalizeScopeCleanup,
  terminalInputPane,
  type TerminalInputPane,
} from "./terminal-pane-key.ts";

// Pictures waiting in a pane's message box (decision 0200): part of the draft, shown as thumbnails, and handed to the
// terminal when the draft is sent. They live in memory only, until they are sent or removed, the pane closes, or this
// device loses access to the computer.

export interface TerminalPicture {
  readonly id: string;
  /** What the thumbnail shows. */
  readonly uri: string;
  readonly type: TerminalImageType;
  /** Base64 of the file. */
  readonly data: string;
}

/** How many pictures one draft holds; each can be as large as the terminal takes. */
export const MAX_TERMINAL_PICTURES = 8;

const NONE: readonly TerminalPicture[] = [];

export interface TerminalPictureStore {
  get(target: TerminalDraftTarget): readonly TerminalPicture[];
  /** False when the draft is full. */
  add(target: TerminalDraftTarget, picture: Omit<TerminalPicture, "id">): boolean;
  remove(target: TerminalDraftTarget, id: string): void;
  /** Drops the pane's pictures (pane closed). */
  forget(target: TerminalDraftTarget): void;
  /** Panes in `scope` that hold pictures. */
  panes(scope: RemoteAccessScope): TerminalInputPane[];
  /** Drops the pictures of every computer this device loses access to. */
  bindAccess(access: TerminalDraftAccessPort): () => void;
  /** Pictures by pane key, for keyed React subscriptions. */
  readonly byPane: Pick<KeyedStore<string, readonly TerminalPicture[]>, "get" | "subscribe">;
}

export function createTerminalPictureStore(): TerminalPictureStore {
  const pictures = createKeyedStore<string, readonly TerminalPicture[]>();
  const panes = new Map<string, TerminalInputPane>();
  let next = 0;

  function set(target: TerminalDraftTarget, list: readonly TerminalPicture[]) {
    const pane = terminalInputPane(target);
    const key = inputPaneKey(pane);
    if (list.length === 0) {
      panes.delete(key);
      pictures.delete(key);
      return;
    }
    panes.set(key, pane);
    pictures.set(key, list);
  }

  function clearScope(written: AccessScopeCleanup) {
    const scope = normalizeScopeCleanup(written);
    for (const [key, pane] of panes) {
      if (pane.scope.origin !== scope.origin) continue;
      if (scope.kind === "environment" && pane.scope.environmentId !== scope.environmentId)
        continue;
      panes.delete(key);
      pictures.delete(key);
    }
  }

  function get(target: TerminalDraftTarget) {
    return pictures.get(inputPaneKey(terminalInputPane(target))) ?? NONE;
  }

  return {
    get,
    add(target, picture) {
      const current = get(target);
      if (current.length >= MAX_TERMINAL_PICTURES) return false;
      next += 1;
      set(target, [...current, { ...picture, id: String(next) }]);
      return true;
    },
    remove(target, id) {
      set(
        target,
        get(target).filter((picture) => picture.id !== id),
      );
    },
    forget: (target) => set(target, NONE),
    panes(written) {
      const { origin, environmentId } = normalizeScope(written);
      return [...panes.values()].filter(
        (pane) => pane.scope.origin === origin && pane.scope.environmentId === environmentId,
      );
    },
    bindAccess: (access) =>
      access.listen((scope, environments, staleOnly) => {
        if (!staleOnly) {
          clearScope(scope);
          return;
        }
        for (const environment of environments) clearScope({ kind: "environment", ...environment });
      }),
    byPane: pictures,
  };
}

export const terminalPictures = createTerminalPictureStore();
