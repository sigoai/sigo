import { foldTailLabel, type AgentTail } from "@sigo/commands/agent-groups";

import { cn } from "./lib/utils.ts";
import { statusTone } from "./status-badge.tsx";

/** Rule M4. The most urgent agent sets the color. A working one moves the dots. */
export function FoldTail({ tail }: { tail: AgentTail }) {
  const { needs, working } = tail;
  return (
    <svg
      role="img"
      aria-label={foldTailLabel(needs, working)}
      className={cn(
        "h-3.5 w-12.5 flex-none fill-current",
        statusTone(needs ? "attention" : "active"),
      )}
      viewBox="0 0 50 14"
    >
      {Array.from({ length: 11 }, (_, column) => {
        const radius = 0.35 + 1.3 * ((column + 1) / 11) ** 1.5;
        return [2.4, 7, 11.6].map((y) => (
          <circle
            key={`${column}:${y}`}
            cx={2 + column * 4.6}
            cy={y}
            r={radius}
            className={working > 0 ? "fold-tail-dot" : undefined}
            style={{ animationDelay: `calc(var(--fold-tail-beat) * ${-column / 9})` }}
          />
        ));
      })}
    </svg>
  );
}
