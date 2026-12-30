// The sheet of a phone where there is room to hang it from its button (rule T12): same controller and same body, but
// over the list only, without a scrim, so what is open stays in sight.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Modal, Platform, Pressable, StyleSheet, View } from "react-native";

import { useElevations } from "../../../platform/theme/elevation.ts";
import { useSheetPresence } from "../sheet-presence/sheetPresence.ts";
import { SheetScopeContext, useSheetScope, type SheetScope } from "./sheetScope.ts";
import { sessionOf, type SheetController } from "./sheetSession.ts";

const ORIENTATIONS: ("portrait" | "portrait-upside-down" | "landscape")[] = [
  "portrait",
  "portrait-upside-down",
  "landscape",
];
const nothing = () => undefined;

export function PopoverSheet<T>({
  controller,
  left,
  top,
  width,
  testID,
  children,
}: {
  readonly controller: SheetController<T>;
  /** Where its corner stands in the window. */
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly testID?: string;
  readonly children: ReactNode;
}) {
  const session = sessionOf(controller);
  const parentId = useSheetScope()?.id ?? null;
  const presence = useSheetPresence();
  const id = useId();
  const [host] = useState(() => ({}));
  const [visible, setVisible] = useState(false);
  const gone = useRef<() => void>(undefined);
  const elevations = useElevations();

  useEffect(
    () =>
      session.attach({
        id,
        parentId,
        presence,
        host,
        driver: {
          present: async () => setVisible(true),
          // iOS presents nothing else while this one is still leaving.
          dismiss: () =>
            new Promise<void>((resolve) => {
              gone.current = resolve;
              setVisible(false);
              if (Platform.OS !== "ios") resolve();
            }),
        },
      }),
    [session, id, parentId, presence, host],
  );

  const scope: SheetScope = {
    id,
    cancel: controller.cancel,
    grabberRoom: 0,
    expand: nothing,
    claimScrollable: () => nothing,
    publishHeader: () => nothing,
    publishFooter: () => nothing,
  };
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      supportedOrientations={ORIENTATIONS}
      onRequestClose={controller.cancel}
      onDismiss={() => gone.current?.()}
      testID={testID}
    >
      <Pressable
        accessibilityLabel="Close"
        onPress={controller.cancel}
        style={StyleSheet.absoluteFill}
      />
      <View
        className="absolute rounded-[32px] border-line bg-surface-modal"
        style={[styles.card, { left, top, width, boxShadow: elevations.overlay }]}
      >
        <SheetScopeContext value={scope}>{children}</SheetScopeContext>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({ card: { borderWidth: StyleSheet.hairlineWidth } });
