import { createDefaultBotGuardrails, type BotAutonomyLevel } from "@sigo/bots/contract";

import { BotAsksPage, BotLimitsPage } from "../../features/bots/bot-answering-settings.tsx";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";
import { BotPanelFrame } from "./bot-panel-frame.tsx";

// DeskBotMaterials `asks` and `limits` (decision 0225).

const noop = () => undefined;

function Asks({
  level,
  disabled,
}: {
  readonly level: BotAutonomyLevel;
  readonly disabled?: boolean;
}) {
  return (
    <BotPanelFrame>
      <BotAsksPage
        botName="Iris"
        level={level}
        guardrails={createDefaultBotGuardrails()}
        disabled={disabled}
        onChange={noop}
        onOpenLimits={noop}
        onBack={noop}
      />
    </BotPanelFrame>
  );
}

function BotAnsweringGallery() {
  return (
    <div className="flex flex-col gap-6">
      <GalleryState title="When it asks you, and while an answer is saved" code="view=asks">
        <Asks level="answer_for_me" />
        <Asks level="ask_everything" disabled />
      </GalleryState>
      <GalleryState title="What Sigo makes sure of" code="view=limits">
        <BotPanelFrame>
          <BotLimitsPage botName="Iris" onBack={noop} />
        </BotPanelFrame>
      </GalleryState>
    </div>
  );
}

export const botAnsweringEntries = {
  "bot-answering": { covers: [], render: BotAnsweringGallery },
} satisfies GalleryGroup;
