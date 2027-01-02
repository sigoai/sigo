// The message that a link leads to: it is brought into view and lit for a moment.
import { GONE_MESSAGE_NOTICE, type BotConversationItem, type BotPlace } from "@sigo/bots/contract";
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { View, type ScrollViewInstance, type ViewInstance } from "react-native";

const LIT_MS = 2000;
/** What of the page stays above the message. */
const ABOVE_PX = 120;

/** The `seq` of the message that is lit now. What draws it also brings it into view. */
export function useLinkedMessage(
  /** Another press on the same link is another object. */
  link: BotPlace | undefined,
  {
    items,
    settled,
    say,
  }: {
    /** What is read of the conversation that the link names. Undefined until then. */
    readonly items: readonly BotConversationItem[] | undefined;
    /** Nothing is missing in `items`. */
    readonly settled: boolean;
    readonly say: (text: string) => void;
  },
): number | undefined {
  const [followed, setFollowed] = useState<{ readonly link: BotPlace; readonly found: boolean }>();
  const [litOf, setLitOf] = useState<BotPlace>();
  const seq = link?.message;
  if (link && seq !== undefined && items && followed?.link !== link) {
    const found = items.some((item) => item.seq === seq);
    if (found || settled) {
      setFollowed({ link, found });
      setLitOf(found ? link : undefined);
    }
  }
  const sayGone = useEffectEvent(() => say(GONE_MESSAGE_NOTICE));
  useEffect(() => {
    if (!followed) return;
    if (!followed.found) sayGone();
    const timer = setTimeout(() => setLitOf(undefined), LIT_MS);
    return () => clearTimeout(timer);
  }, [followed]);
  return litOf?.message;
}

/** The scroll view that a `LinkedRow` is in. */
export const LinkedScrollContext = createContext<RefObject<ScrollViewInstance | null> | undefined>(
  undefined,
);

/** One message. While it is lit it has a ground, and it scrolls into view in a `LinkedScrollContext`. */
export function LinkedRow({
  lit,
  children,
}: {
  readonly lit: boolean;
  readonly children: ReactNode;
}) {
  const row = useRef<ViewInstance>(null);
  const scroll = use(LinkedScrollContext);
  useEffect(() => {
    const view = scroll?.current;
    if (!lit || !view) return;
    const inner = view.getInnerViewRef();
    if (!inner) return;
    row.current?.measureLayout(inner, (_x, y) =>
      view.scrollTo({ y: Math.max(0, y - ABOVE_PX), animated: false }),
    );
  }, [lit, scroll]);
  return (
    <View ref={row} className={lit ? "rounded-[22px] bg-fill-selected" : ""}>
      {children}
    </View>
  );
}
