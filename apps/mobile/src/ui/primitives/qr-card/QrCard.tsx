// QR code block: white card + dark modules, optional center icon. Modules and background are always near-black on pure white,
// never inverted with theme -- scanners have poor recognition on inverted or low-contrast codes. Hidden from screen readers; the adjacent text row reads the full value.
import type { ReactNode } from "react";
import { View } from "react-native";
import QRCodeStyled from "react-native-qrcode-styled";

import { RAD } from "../../foundation/radius.ts";

// QR recognition constraint, not brand / decorative colors.
const QR_SURFACE = "#FFFFFF";
const QR_INK = "#0A0C0D";

export type QrCardSize = "sm" | "md" | "lg";

/** Code side length and white quiet zone (pt): sm = beside a text, md = in-app address card, lg = share card. */
const SIZE_METRICS: Record<QrCardSize, { readonly code: number; readonly quietZone: number }> = {
  sm: { code: 92, quietZone: 8 },
  md: { code: 140, quietZone: 15 },
  lg: { code: 196, quietZone: 12 },
};

const LOGO_RING = 4;

interface QrCardProps {
  /** Content encoded into the QR code (raw text, untruncated). */
  readonly value: string;
  readonly size?: QrCardSize;
  /** Center icon over the code; under error correction level M, icon plus white ring must stay within ~5% of the code area. */
  readonly logo?: ReactNode;
  /** Layout classes only (margin / alignment / positioning). */
  readonly className?: string;
  readonly testID?: string;
}

export function QrCard({ value, size = "md", logo, className, testID }: QrCardProps) {
  const { code, quietZone } = SIZE_METRICS[size];
  return (
    <View
      {...(testID === undefined ? {} : { testID })}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      {...(className === undefined ? {} : { className })}
      style={{ padding: quietZone, borderRadius: RAD.card, backgroundColor: QR_SURFACE }}
    >
      <QRCodeStyled data={value} size={code} padding={0} color={QR_INK} />
      {logo !== undefined && (
        <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
          <View style={{ padding: LOGO_RING, borderRadius: RAD.full, backgroundColor: QR_SURFACE }}>
            {logo}
          </View>
        </View>
      )}
    </View>
  );
}
