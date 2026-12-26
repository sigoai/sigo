import type { AnsweringLevel } from "@sigo/bots/contract";

import {
  BotAnsweringSettings,
  BotGuarantees,
} from "../../features/bots/bot-answering-settings.tsx";
import { BotSettingsSection } from "../../features/bots/bot-settings-section.tsx";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

// DeskBotMaterials `settings`, `settingsLevel` and `settingsLimits` (decision 0208): only the parts that are new. The
// page of settings still shows the three stored levels until SIGO-1328 is wired.

const noop = () => undefined;

function Working({
  level,
  disabled,
}: {
  readonly level: AnsweringLevel;
  readonly disabled?: boolean;
}) {
  return (
    <div className="w-83 rounded-panel bg-surface-popover p-2">
      <BotSettingsSection label="Working alone">
        <BotAnsweringSettings
          botName="Iris"
          level={level}
          disabled={disabled}
          onChange={noop}
          onOpenGuarantees={noop}
        />
      </BotSettingsSection>
    </div>
  );
}

function BotAnsweringGallery() {
  return (
    <div className="flex flex-col gap-6">
      <GalleryState title="Answer for me">
        <Working level="answer_for_me" />
      </GalleryState>
      <GalleryState title="Ask me everything, being saved">
        <Working level="ask_me_everything" disabled />
      </GalleryState>
      <GalleryState title="What Sigo guarantees">
        <div className="w-83 rounded-panel bg-surface-popover py-2">
          <BotGuarantees botName="Iris" />
        </div>
      </GalleryState>
    </div>
  );
}

function BotAnsweringMenuGallery() {
  return (
    <GalleryState title="Two levels, each with what it means">
      <div data-gallery-trigger className="min-h-80">
        <Working level="answer_for_me" />
      </div>
    </GalleryState>
  );
}

export const botAnsweringEntries = {
  "bot-answering": { covers: [], render: BotAnsweringGallery },
  "bot-answering-menu": { covers: [], render: BotAnsweringMenuGallery },
} satisfies GalleryGroup;
