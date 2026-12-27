import type { BotSummary } from "@sigo/bots/contract";
import type { ReactNode } from "react";

import {
  BotHomeCardBar,
  BOT_HOME_BAR_TITLE_CLASS,
  BotHomeCardBody,
} from "../../features/bots/bot-home-card.tsx";
import {
  OutsideConversationView,
  OutsideList,
} from "../../features/bots/bot-outside-conversation.tsx";
import { GalleryState } from "../gallery-frame.tsx";
import { conversations, outside, transcript } from "./bot-outside-fixtures.ts";

const noop = () => undefined;

export function RailCard({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex h-225 w-87 flex-none">
      <div className="bot-page">
        <div className="bot-page-card bot-page-home w-83">{children}</div>
      </div>
    </div>
  );
}

export function OutsideGallery({ bot }: { readonly bot: BotSummary }) {
  return (
    <>
      <GalleryState title="Reading along" code="view=oneOutside">
        <RailCard>
          <BotHomeCardBar onBack={noop}>
            <h2 className={BOT_HOME_BAR_TITLE_CLASS}>{outside.title}</h2>
          </BotHomeCardBar>
          <OutsideConversationView
            bot={bot}
            outside={outside}
            transcript={transcript}
            offline={false}
            stopping={false}
            notStopped={false}
            onStop={noop}
            onFresh={noop}
          />
        </RailCard>
      </GalleryState>
      <GalleryState title="Outside conversations" code="view=outside|outsideOffline">
        {[false, true].map((offline) => (
          <RailCard key={String(offline)}>
            <BotHomeCardBar onBack={noop}>
              <h2 className={BOT_HOME_BAR_TITLE_CLASS}>Outside conversations</h2>
            </BotHomeCardBar>
            <BotHomeCardBody>
              <OutsideList
                botName="Iris"
                conversations={conversations}
                offline={offline}
                all
                onShowAll={noop}
                onOpen={noop}
              />
            </BotHomeCardBody>
          </RailCard>
        ))}
      </GalleryState>
    </>
  );
}
