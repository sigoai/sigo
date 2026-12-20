import { View } from "nsh";

export interface QrMatrixProps {
  readonly modules: readonly string[];
}

const QUIET_ZONE = 4;

export function QrMatrix(props: QrMatrixProps) {
  const quiet = "0".repeat(QUIET_ZONE);
  const blank = "0".repeat(props.modules.length + QUIET_ZONE * 2);
  const margin = Array<string>(QUIET_ZONE).fill(blank);
  const rows = [...margin, ...props.modules.map((row) => quiet + row + quiet), ...margin];

  return (
    <View
      testID="desk-add-phone-qr"
      role="image"
      accessibilityLabel="QR code for adding a phone"
      class="w-[212px] h-[212px] flex-col"
      style={{ backgroundColor: "#FFFFFF" }}
    >
      {rows.map((row) => (
        <View class="flex-1 flex-row">
          {(row.match(/0+|1+/gu) ?? []).map((run) => (
            <View
              style={{
                flex: run.length,
                backgroundColor: run.startsWith("1") ? "#000000" : "#FFFFFF",
              }}
            />
          ))}
        </View>
      ))}
    </View>
  );
}
