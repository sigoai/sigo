import { useStore } from "@sigo/state/react";
import { createContext, use } from "react";

/** Whether the list beside the page is away, in the browser. The native shell has its own list and says it below. */
export const ListFoldedContext = createContext<boolean | undefined>(undefined);

/** Room that native leaves for its window controls, which lie over the page only while the native list is folded. */
const NATIVE_INSET = "--sigo-native-header-inset";

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
  return () => observer.disconnect();
}

const isNativeListFolded = () =>
  Number.parseFloat(document.documentElement.style.getPropertyValue(NATIVE_INSET)) > 0;

const nativeList = {
  subscribe,
  getState: isNativeListFolded,
  getInitialState: () => false,
};

/** Whether the list of the Place in front is not beside the page, so the page has to offer what it lists. */
export function useListFolded(): boolean {
  const inBrowser = use(ListFoldedContext);
  const onDesktop = useStore(nativeList, (folded) => folded);
  return inBrowser ?? onDesktop;
}
