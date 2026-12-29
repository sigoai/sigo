import type { BotSummary } from "@sigo/bots/contract";

import {
  BOT_HOME_BAR_TITLE_CLASS,
  BotHomeCardBar,
  BotHomePage,
} from "../../features/bots/bot-home-card.tsx";
import { BOT_HOME_TITLES } from "../../features/bots/bot-home-view.ts";
import {
  OutsideConversationView,
  OutsideList,
} from "../../features/bots/bot-outside-conversation.tsx";
import { GalleryState } from "../gallery-frame.tsx";
import { GALLERY_REACH } from "./bot-attachments-fixtures.ts";
import { conversations, outside, transcript } from "./bot-outside-fixtures.ts";
import { BotPanelFrame } from "./bot-panel-frame.tsx";

const noop = () => undefined;

export function OutsideGallery({ bot }: { readonly bot: BotSummary }) {
  return (
    <>
      <GalleryState
        title="Outside conversations, and while the computer is offline"
        code="view=outside|outsideOffline"
      >
        {[false, true].map((offline) => (
          <BotPanelFrame key={String(offline)}>
            <BotHomePage
              title={BOT_HOME_TITLES.outsideList}
              to={BOT_HOME_TITLES.knowledge}
              onBack={noop}
            >
              <OutsideList
                botName={bot.name}
                conversations={conversations}
                offline={offline}
                onOpen={noop}
              />
            </BotHomePage>
          </BotPanelFrame>
        ))}
      </GalleryState>
      <GalleryState title="One Outside conversation" code="view=oneOutside">
        <BotPanelFrame>
          <BotHomeCardBar to={BOT_HOME_TITLES.outsideList} onBack={noop}>
            <h2 className={BOT_HOME_BAR_TITLE_CLASS}>{outside.title}</h2>
          </BotHomeCardBar>
          <OutsideConversationView
            bot={bot}
            target={GALLERY_REACH.target}
            outside={outside}
            transcript={transcript}
            offline={false}
            stopping={false}
            notStopped={false}
            onStop={noop}
            onFresh={noop}
          />
        </BotPanelFrame>
      </GalleryState>
    </>
  );
}
