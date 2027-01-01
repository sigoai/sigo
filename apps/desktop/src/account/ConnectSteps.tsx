import { Text, View } from "nsh";

import { Icon } from "../ui/index.ts";

/** What is left to do: the owner approves, the device answers, or nothing. */
export type ConnectStep = "approve" | "connect" | "done";

const ORDER: readonly ConnectStep[] = ["approve", "connect", "done"];

/**
 * The three steps of connecting a device (`DeskDeviceRequest.dc.html`, decision 0268): the same in
 * the dialog and on the Add phone page.
 */
export function ConnectSteps(props: { readonly step: ConnectStep }) {
  // `Signed in` is done before the computer hears of the device.
  const at = () => ORDER.indexOf(props.step) + 1;
  const names = () => ["Signed in", at() > 1 ? "Approved" : "Approve here", "Connected"];
  return (
    <View testID="connect-steps" class="flex-row items-center gap-2.5">
      {() =>
        names().map((name, index) => {
          const done = index < at();
          const now = index === at();
          return (
            <>
              {index > 0 ? <View class="w-7 h-px bg-line-control" /> : null}
              <View
                accessible
                accessibilityLabel={`Step ${index + 1} of 3, ${name}${done ? ", done" : now ? ", now" : ""}`}
                class="flex-row items-center gap-1.5"
              >
                {done ? (
                  <Icon name="check" size="sm" tone="done" />
                ) : (
                  <View
                    class={`w-[18px] h-[18px] items-center justify-center rounded-(--radius-capsule) ${now ? "bg-fill-primary" : "bg-fill-regular"}`}
                  >
                    <Text
                      class={`text-[11px] font-semibold select-none ${now ? "text-fg-on-primary" : "text-fg-muted"}`}
                    >
                      {String(index + 1)}
                    </Text>
                  </View>
                )}
                <Text
                  class={`text-(--text-body) select-none ${now ? "font-semibold text-fg" : "text-fg-subtle"}`}
                >
                  {name}
                </Text>
              </View>
            </>
          );
        })
      }
    </View>
  );
}
