// Skeleton list: progressbar semantic wrapper + unified pulse + N slots. It keeps its room from the start and shows after
// 300 ms (rule M10), so what loads at once neither flashes nor jumps.
// Each slot is either a uniform placeholder block or a custom row skeleton matching the ready state.
import { Fragment, type ReactNode } from "react";
import { View } from "react-native";

import { Skeleton, SkeletonBlocks } from "../../primitives/skeleton/Skeleton.tsx";
import { skeletonSlotKeys } from "../../primitives/skeleton/skeletonSlotKeys.ts";
import { SKELETON_AFTER_MS, useAfter } from "../chat-thread/useAfter.ts";

const SLOT_KEYS_BY_COUNT = new Map<number, readonly string[]>();

function slotKeysFor(count: number): readonly string[] {
  const cached = SLOT_KEYS_BY_COUNT.get(count);
  if (cached !== undefined) return cached;
  const keys = skeletonSlotKeys("skeleton-list", count);
  SLOT_KEYS_BY_COUNT.set(count, keys);
  return keys;
}

export interface SkeletonSlot {
  readonly index: number;
  readonly first: boolean;
}

interface SkeletonListBaseProps {
  readonly count: number;
  readonly accessibilityLabel: string;
  readonly testID?: string;
  readonly className?: string;
  readonly header?: ReactNode;
}

type SkeletonListProps = SkeletonListBaseProps &
  (
    | {
        /** Size and radius for uniform placeholder blocks (`h-[58px] w-full rounded-card`). */
        readonly itemClassName: string;
        readonly renderItem?: never;
      }
    | {
        readonly renderItem: (slot: SkeletonSlot) => ReactNode;
        readonly itemClassName?: never;
      }
  );

export function SkeletonList({
  count,
  accessibilityLabel,
  testID,
  className,
  header,
  ...item
}: SkeletonListProps) {
  const visible = useAfter(SKELETON_AFTER_MS, "loading");
  return (
    <View
      testID={testID}
      className={visible ? "" : "opacity-0"}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={accessibilityLabel}
      accessibilityLiveRegion="polite"
      accessibilityState={{ busy: true }}
    >
      <SkeletonBlocks className={className ?? ""}>
        {header}
        {slotKeysFor(count).map((slotKey, index) => (
          <Fragment key={slotKey}>
            {item.renderItem === undefined ? (
              <Skeleton className={item.itemClassName} />
            ) : (
              item.renderItem({ index, first: index === 0 })
            )}
          </Fragment>
        ))}
      </SkeletonBlocks>
    </View>
  );
}
