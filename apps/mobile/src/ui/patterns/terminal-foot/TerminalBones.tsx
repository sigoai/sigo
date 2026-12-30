// Lines where the terminal will be, while it opens (IOSTerminal `opening`): they come after 300 ms, so a terminal that
// opens at once shows none (rule T17).
import { View } from "react-native";

import { SkeletonBlocks } from "../../primitives/skeleton/Skeleton.tsx";
import { SKELETON_AFTER_MS, useAfter } from "../chat-thread/useAfter.ts";

/** How wide each line is, in percent; 0 leaves one out. */
const LINES = [78, 34, 52, 46, 0, 30, 64, 64, 60, 0, 88, 56] as const;

export function TerminalBones() {
  const shown = useAfter(SKELETON_AFTER_MS, "opening");
  if (!shown) return null;
  return (
    <View testID="terminal-bones">
      <SkeletonBlocks className="gap-[9px] px-[16px] pt-[8px]">
        {LINES.map((width, at) => (
          <View
            // oxlint-disable-next-line react/no-array-index-key -- a fixed drawing
            key={at}
            className={`h-[11px] rounded-[5px] ${width === 0 ? "" : "bg-fill-regular"}`}
            style={{ width: `${width}%` }}
          />
        ))}
      </SkeletonBlocks>
    </View>
  );
}
