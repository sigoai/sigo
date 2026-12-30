import { act } from "react";
import { createRoot } from "test-renderer";
import { expect, it, vi } from "vitest";

const OFFICIAL = new URL("https://api.sigo.sh");
vi.mock("react-native", () => ({
  Pressable: "Pressable",
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: "Text",
  View: "View",
}));
vi.mock("../ui/index.ts", () => ({ Button: "Button", Field: "Field", FieldError: "FieldError" }));
vi.mock("./account-api.ts", () => ({
  accountApi: () => ({ probe: async () => ({ ok: true, providers: ["github"] }) }),
}));
vi.mock("./service-choice.ts", () => ({
  isOfficial: () => false,
  officialService: new URL("https://api.sigo.sh"),
}));

import { ServiceSwitch } from "./service-switch.tsx";

it("says when the chosen server could not be saved, from the form and for Sigo's own", async () => {
  const onChange = vi.fn(() => false);
  const root = createRoot({ textComponentTypes: ["Text", "Button", "FieldError"] });
  act(() =>
    root.render(
      <ServiceSwitch service={new URL("https://sigo.internal.example")} onChange={onChange} />,
    ),
  );
  const button = (label: string) =>
    root.container.queryAll((node) => node.type === "Button" && node.props.children === label)[0];
  const quiet = (id: string) =>
    root.container.queryAll((node) => node.type === "Pressable" && node.props.testID === id)[0];
  const problem = () => root.container.queryAll((node) => node.type === "FieldError")[0]?.props;
  const copy = "Could not save this server on the phone. Try again.";

  act(() => quiet("service-switch")?.props.onPress());
  act(() => quiet("service-official")?.props.onPress());
  expect(onChange).toHaveBeenCalledWith(OFFICIAL);
  expect(problem()?.children).toBe(copy);

  act(() =>
    root.container
      .queryAll((node) => node.type === "Field")[0]
      ?.props.onChangeText("https://other.example"),
  );
  await act(async () => button("Connect")?.props.onPress());
  expect(problem()?.children).toBe(copy);
  // The form stays open with the address that was typed.
  expect(root.container.queryAll((node) => node.type === "Field")[0]?.props.value).toBe(
    "https://other.example",
  );
  act(() => root.unmount());
});
