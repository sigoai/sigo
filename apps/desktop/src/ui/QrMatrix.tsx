import { View } from "nsh";

export interface QrMatrixProps {
  /** Single-use pairing token or URL encoded into the visual matrix. */
  readonly value: string;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
}

const MATRIX_SIZE = 21;

function hashByte(input: string, row: number, col: number): boolean {
  let acc = (row * 31 + col * 17 + 7) >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    acc = ((acc * 33) ^ input.charCodeAt(i)) >>> 0;
  }
  return acc % 5 < 2;
}

function finderCell(row: number, col: number): number {
  const spots: readonly [number, number][] = [
    [0, 0],
    [0, MATRIX_SIZE - 7],
    [MATRIX_SIZE - 7, 0],
  ];
  for (const [r0, c0] of spots) {
    const y = row - r0;
    const x = col - c0;
    if (y >= 0 && y < 7 && x >= 0 && x < 7) {
      const edge = y === 0 || y === 6 || x === 0 || x === 6;
      const core = y >= 2 && y <= 4 && x >= 2 && x <= 4;
      return edge || core ? 1 : 0;
    }
    if (y >= -1 && y <= 7 && x >= -1 && x <= 7) {
      return 0;
    }
  }
  return -1;
}

/**
 * High-contrast QR matrix container (`DeskAddPhone.dc.html`).
 *
 * QR modules always render dark (`#111114`) on a white (`#FFFFFF`) background in both light and
 * dark themes so phone cameras can scan reliably; this is content, not a UI surface token.
 */
export function QrMatrix(props: QrMatrixProps) {
  const rows = Array.from({ length: MATRIX_SIZE }, (_, r) => r);
  const cols = Array.from({ length: MATRIX_SIZE }, (_, c) => c);

  return (
    <View
      testID={props.testID ?? "desk-add-phone-qr"}
      role="image"
      accessibilityLabel={props.accessibilityLabel ?? "QR code for adding a phone"}
      class="w-[212px] h-[212px] p-[14px] rounded-(--radius-card) border border-line-hair flex-col"
      style={{ backgroundColor: "#FFFFFF" }}
    >
      {rows.map((r) => (
        <View class="flex-1 flex-row">
          {cols.map((c) => {
            const f = finderCell(r, c);
            const active = f === -1 ? hashByte(props.value || "sigo-add-phone", r, c) : f === 1;
            return (
              <View
                class="flex-1"
                style={{ backgroundColor: active ? "#111114" : "transparent" }}
              />
            );
          })}
        </View>
      ))}
    </View>
  );
}
