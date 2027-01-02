// "Start fresh with <Bot>?" (IOSBotChat fresh, decision 0205), over Bot settings.
import {
  freshStartCopy,
  freshStartNotice,
  type FreshStart,
  type FreshStartPlace,
} from "@sigo/bots/headless";
import { Text, View } from "react-native";

import { Button, Callout, Sheet, SheetHeader, type SheetController } from "../ui/index.ts";

interface BotFreshStartContentProps {
  readonly botName: string;
  readonly place?: FreshStartPlace;
  readonly freshStart: FreshStart;
  readonly onDone: () => void;
}

/** The question itself. What the Bot has to finish first goes away by itself, and the button works then. */
export function BotFreshStartContent({
  botName,
  place,
  freshStart,
  onDone,
}: BotFreshStartContentProps) {
  const { pending, problem, waiting } = freshStart;
  const copy = freshStartCopy(botName, place);
  const failed = problem !== null && !waiting;
  return (
    <>
      <SheetHeader title={copy.title} />
      <View className="gap-4 px-4 pb-2">
        <Text testID="bot-fresh-start-text" className="text-body text-fg-muted">
          {copy.consequence}
        </Text>
        {problem !== null && !pending && (
          <Callout
            tone={failed ? "destructive" : "neutral"}
            size="md"
            alert
            testID="bot-fresh-start-problem"
          >
            {freshStartNotice(problem, botName)}
          </Callout>
        )}
        <Button
          full
          disabled={waiting}
          loading={pending}
          testID="bot-fresh-start-confirm"
          onPress={() => freshStart.start(onDone)}
        >
          {failed ? "Try again" : "Start fresh"}
        </Button>
      </View>
    </>
  );
}

export function BotFreshStartSheet({
  controller,
  ...content
}: BotFreshStartContentProps & { readonly controller: SheetController<void> }) {
  return (
    <Sheet
      controller={controller}
      dismissible={!content.freshStart.pending}
      testID="bot-fresh-start-sheet"
    >
      <BotFreshStartContent {...content} />
    </Sheet>
  );
}
