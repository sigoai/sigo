import { createUploadTray } from "@sigo/bots/client";

import type { PickedPicture, PictureTray } from "../picture-sources.ts";
import type { BotDraftTarget, TerminalDraftAccessPort } from "../terminal-drafts.ts";
import { normalizeScope, normalizeScopeCleanup } from "../terminal-pane-key.ts";

// The pictures that wait in the message field of each conversation with a Bot, beside its words. They live in memory
// only, until they are sent or removed, the Bot is deleted, or this device loses access to the computer.

export type BotPicturePlace = BotDraftTarget & { readonly conversationId: string };

interface KeptTray {
  readonly place: BotPicturePlace;
  readonly tray: PictureTray;
}

export interface BotPictureTrays {
  /** The same tray for as long as the conversation has one. */
  readonly of: (place: BotPicturePlace) => PictureTray;
  readonly forgetBot: (bot: BotDraftTarget) => void;
  /** Drops the pictures of every computer this device loses access to. */
  readonly bindAccess: (access: TerminalDraftAccessPort) => () => void;
}

export function createBotPictureTrays(): BotPictureTrays {
  const kept = new Map<string, KeptTray>();

  function forget(matches: (place: BotPicturePlace) => boolean) {
    for (const [key, { place, tray }] of kept) {
      if (!matches(place)) continue;
      tray.connect(undefined);
      tray.clear();
      kept.delete(key);
    }
  }

  return {
    of(written) {
      const { origin } = normalizeScope({ ...written, origin: written.serviceOrigin });
      const { environmentId, botId, conversationId } = written;
      const key = JSON.stringify([origin, environmentId, botId, conversationId]);
      const known = kept.get(key);
      if (known) return known.tray;
      const tray = createUploadTray<PickedPicture>();
      kept.set(key, {
        place: { serviceOrigin: origin, environmentId, botId, conversationId },
        tray,
      });
      return tray;
    },
    forgetBot(bot) {
      const { origin } = normalizeScope({ ...bot, origin: bot.serviceOrigin });
      forget(
        ({ serviceOrigin, environmentId, botId }) =>
          serviceOrigin === origin && environmentId === bot.environmentId && botId === bot.botId,
      );
    },
    bindAccess: (access) =>
      access.listen((written, environments, staleOnly) => {
        const scope = normalizeScopeCleanup(written);
        const stale = environments.map((environment) => normalizeScope(environment));
        forget(({ serviceOrigin, environmentId }) =>
          staleOnly
            ? stale.some(
                (gone) => gone.origin === serviceOrigin && gone.environmentId === environmentId,
              )
            : scope.origin === serviceOrigin &&
              (scope.kind === "service" || scope.environmentId === environmentId),
        );
      }),
  };
}

export const botPictureTrays = createBotPictureTrays();
