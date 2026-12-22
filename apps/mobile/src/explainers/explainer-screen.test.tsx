import { act } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, expect, it, vi } from "vitest";

const account = vi.hoisted(() => ({
  accountId: "account" as string | undefined,
  bearerHash: "hash",
  offline: false,
  loading: false,
  checking: false,
  retry: vi.fn(),
}));
const body = vi.hoisted(() => ({
  isError: true,
  isPending: false,
  isLoading: false,
  isFetching: false,
  data: undefined,
  refetch: vi.fn(),
}));
vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  Image: "Image",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 0.5, absoluteFill: {} },
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  useWindowDimensions: () => ({ fontScale: 1 }),
}));
vi.mock("../platform/theme/useThemeColors.ts", () => ({ useThemeColors: () => ({}) }));
vi.mock("../ui/index.ts", () => ({
  Button: "Button",
  EmptyState: "EmptyState",
  LoadingPanel: "LoadingPanel",
  Segmented: "Segmented",
}));
vi.mock("../inbox/inbox-screen.tsx", () => ({ useNow: () => 1 }));
vi.mock("../page-header/page-header-slot.tsx", () => ({ PageHeaderDeclaration: "PageHeader" }));
vi.mock("./explainer-data.ts", () => ({ useExplainerBody: () => body }));
vi.mock("./explainer-interactions.tsx", () => ({ MobileExplainerInteractions: "Interactions" }));
vi.mock("./explainer-public-review.tsx", () => ({ MobileExplainerPublicReview: "Review" }));
vi.mock("./explainer-reader-account.ts", () => ({ useExplainerReaderAccount: () => account }));
vi.mock("./explainer-search.tsx", () => ({ ExplainerSearchResults: "SearchResults" }));
vi.mock("./native-explainer-reader.tsx", () => ({ NativeExplainerReader: "Reader" }));

import { MobileExplainerScreen } from "./explainer-screen.tsx";

function tryAgain() {
  const root = createRoot({ textComponentTypes: ["Text", "Button"] });
  act(() =>
    root.render(
      <MobileExplainerScreen
        service={new URL("https://api.sigo.sh")}
        target={{ id: "explainer" }}
        onBack={vi.fn()}
        onCloseReview={vi.fn()}
      />,
    ),
  );
  const button = root.container.queryAll(
    (node) => node.type === "Button" && node.props.children === "Try again",
  )[0];
  act(() => root.unmount());
  return button?.props;
}

beforeEach(() => {
  account.checking = false;
  body.isFetching = false;
});

it("shows that Try again is reading the page or checking the account again", () => {
  expect(tryAgain()).toMatchObject({ loading: false });
  body.isFetching = true;
  expect(tryAgain()).toMatchObject({ loading: true });
  body.isFetching = false;
  account.checking = true;
  expect(tryAgain()).toMatchObject({ loading: true });
});
