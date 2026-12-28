// Rules or Memory of a Bot, one text to write in like a note (IOSBotChat `rules`, decision 0220).
import type { BotDocumentKind } from "@sigo/bots/contract";
import { useEffect, useEffectEvent } from "react";
import { Text, TextInput, View } from "react-native";

import { Button } from "../ui/index.ts";
import { useChatLook } from "../ui/patterns/chat-thread/useChatLook.ts";
import { HomeText } from "./bot-home-parts.tsx";
import { botDocumentTitle, type BotDocumentDraft } from "./use-bot-documents.ts";

export function BotDocumentPage({
  botName,
  kind,
  draft: { keepMine, leave, outdated, saving, takeNewer, text, write },
}: {
  readonly botName: string;
  readonly kind: BotDocumentKind;
  readonly draft: BotDocumentDraft;
}) {
  const { radius } = useChatLook();
  const title = botDocumentTitle(kind);
  const goAway = useEffectEvent(leave);
  // A page that goes away does not blur its field.
  useEffect(() => () => goAway(), []);

  return (
    <View testID={`bot-doc-${kind}`} className="gap-4">
      <HomeText>
        {kind === "soul"
          ? `${botName} reads these before every task.`
          : `${botName} adds to this as it learns. You can change or remove anything.`}
      </HomeText>
      {outdated && (
        <View accessibilityLiveRegion="polite" testID="bot-doc-outdated" className="gap-2.5">
          <Text className="px-1 text-title text-fg">
            {`${title} changed while you were writing. Which text stays?`}
          </Text>
          <View className="flex-row gap-2">
            <Button variant="secondary" testID="bot-doc-mine" onPress={keepMine}>
              Mine
            </Button>
            <Button variant="secondary" testID="bot-doc-newer" onPress={takeNewer}>
              The newer one
            </Button>
          </View>
        </View>
      )}
      <TextInput
        testID={`bot-doc-editor-${kind}`}
        accessibilityLabel={title}
        accessibilityState={{ busy: saving }}
        value={text}
        onChangeText={write}
        onBlur={leave}
        multiline
        textAlignVertical="top"
        className={`h-[420px] bg-fill-faint px-[18px] py-4 text-title font-normal text-fg ${radius}`}
      />
    </View>
  );
}
