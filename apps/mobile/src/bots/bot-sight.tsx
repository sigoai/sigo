// That the model of the Bot cannot see images (BotAttachments board, decision 0237), with the way out.
import { cannotSeeImages } from "@sigo/bots/contract";
import type { BotActionTarget } from "@sigo/bots/headless";
import { useBotSeesImages } from "@sigo/model-access/headless";
import { Text, View } from "react-native";

import { QuietButton } from "./bot-picture-tray.tsx";

interface CannotSeeImagesProps {
  /** Under a message, or above the field before one is sent. */
  readonly place: "message" | "field";
  readonly botName: string;
  readonly onChangeModel: () => void;
}

/** Says so once this phone knows it, and until the Bot has another model. */
export function BotSight({
  target,
  botId,
  live,
  ...line
}: CannotSeeImagesProps & {
  readonly target: Pick<BotActionTarget, "environmentKey" | "rpc">;
  readonly botId: string;
  readonly live: boolean;
}) {
  const sees = useBotSeesImages(target.environmentKey, target.rpc, botId, live);
  return sees === false ? <CannotSeeImages {...line} /> : null;
}

export function CannotSeeImages({ place, botName, onChangeModel }: CannotSeeImagesProps) {
  return (
    <View
      className={`flex-row items-center gap-[2px] pr-[2px] ${place === "field" ? "pl-[18px] pt-[6px]" : "justify-end pl-[16px]"}`}
    >
      <Text accessibilityLiveRegion="polite" className="shrink text-label text-fg-muted">
        {cannotSeeImages(botName)}
      </Text>
      <QuietButton label="Change model" onPress={onChangeModel} className="-my-[6px]" />
    </View>
  );
}
