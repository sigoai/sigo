import { useId } from "react";
import type * as React from "react";

import {
  resolveAgentIcon,
  type AgentIconEntry,
  type AgentIconShape,
} from "./agent-icons/catalog.ts";
import {
  ANTIGRAVITY_BLOBS,
  ANTIGRAVITY_MASK,
  CODEX_PATH,
  CODEX_STOPS,
  KIRO_BODY,
  KIRO_EYES,
  KIRO_MASK,
  KIRO_TILE,
} from "./agent-icons/special.ts";
import { cn } from "./lib/utils.ts";

export interface AgentMarkProps extends Omit<React.ComponentProps<"span">, "children"> {
  /** Agent identifier reported by core (`status.app`, e.g. `claude`, `claude-code`, `codex`, `agy`), or null/undefined for plain terminals / unreported apps. */
  agent?: string | null | undefined;
  /** Icon used when `agent` is omitted or empty: `"shell"` for plain terminals (`PaneCard`, Inbox fallback), `"agent"` for reported Inbox entries. */
  fallback?: "shell" | "agent" | undefined;
  /** `"md"` (16px, top-level Inbox rows and PaneCard headers) or `"sm"` (14px, nested sub-agent rows). */
  size?: "sm" | "md" | undefined;
}

const SIZE_CLASS = {
  sm: "size-3.5",
  md: "size-4",
} as const;

function CodexSvg({ uid }: { uid: string }) {
  const gradId = `${uid}-codex-grad`;
  // Outer white tile from the upstream SVG is omitted so the blue-purple mark sits bare on both dark and light themes.
  return (
    <svg aria-hidden="true" className="size-full" viewBox="2 2 20 20">
      <path d={CODEX_PATH} fill={`url(#${gradId})`} />
      <defs>
        <linearGradient id={gradId} gradientUnits="userSpaceOnUse" x1="12" x2="12" y1="3" y2="21">
          {CODEX_STOPS.map((stop) => (
            <stop key={stop.offset} offset={stop.offset} stopColor={stop.color} />
          ))}
        </linearGradient>
      </defs>
    </svg>
  );
}

function AntigravitySvg({ uid }: { uid: string }) {
  const maskId = `${uid}-agy-mask`;
  return (
    <svg aria-hidden="true" className="size-full" viewBox="0 0 24 24">
      <mask id={maskId} height="23" maskUnits="userSpaceOnUse" width="24" x="0" y="1">
        <path d={ANTIGRAVITY_MASK} fill="#fff" />
      </mask>
      <g mask={`url(#${maskId})`}>
        {ANTIGRAVITY_BLOBS.map((blob) => (
          <g key={blob.id} filter={`url(#${uid}-agy-f${blob.id})`}>
            <path d={blob.d} fill={blob.fill} />
          </g>
        ))}
      </g>
      <defs>
        {ANTIGRAVITY_BLOBS.map((blob) => (
          <filter
            key={blob.id}
            id={`${uid}-agy-f${blob.id}`}
            colorInterpolationFilters="sRGB"
            filterUnits="userSpaceOnUse"
            height={blob.height}
            width={blob.width}
            x={blob.x}
            y={blob.y}
          >
            <feFlood floodOpacity="0" result="BackgroundImageFix" />
            <feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
            <feGaussianBlur stdDeviation={blob.blur} />
          </filter>
        ))}
      </defs>
    </svg>
  );
}

function KiroSvg({ uid }: { uid: string }) {
  const maskId = `${uid}-kiro-mask`;
  return (
    <svg aria-hidden="true" className="size-full" viewBox="0 0 1200 1200" fill="none">
      <rect
        width={KIRO_TILE.size}
        height={KIRO_TILE.size}
        rx={KIRO_TILE.radius}
        fill={KIRO_TILE.color}
      />
      <mask
        id={maskId}
        style={{ maskType: "luminance" }}
        maskUnits="userSpaceOnUse"
        x="272"
        y="202"
        width="655"
        height="796"
      >
        <path d={KIRO_MASK} fill="white" />
      </mask>
      <g mask={`url(#${maskId})`}>
        <path d={KIRO_BODY} fill="white" />
        <path d={KIRO_EYES[0]} fill="black" />
        <path d={KIRO_EYES[1]} fill="black" />
      </g>
    </svg>
  );
}

function renderShape(shape: AgentIconShape, index: number) {
  if (shape.tag === "path") {
    return (
      <path
        key={index}
        d={shape.d}
        {...(shape.fill !== undefined && { fill: shape.fill })}
        {...(shape.fillRule !== undefined && { fillRule: shape.fillRule })}
        {...(shape.clipRule !== undefined && { clipRule: shape.clipRule })}
      />
    );
  }
  if (shape.tag === "rect") {
    return (
      <rect
        key={index}
        {...(shape.x !== undefined && { x: shape.x })}
        {...(shape.y !== undefined && { y: shape.y })}
        {...(shape.width !== undefined && { width: shape.width })}
        {...(shape.height !== undefined && { height: shape.height })}
        {...(shape.rx !== undefined && { rx: shape.rx })}
        {...(shape.fill !== undefined && { fill: shape.fill })}
      />
    );
  }
  return (
    <polygon
      key={index}
      points={shape.points}
      {...(shape.fill !== undefined && { fill: shape.fill })}
    />
  );
}

function AgentSvg({ entry, uid }: { entry: AgentIconEntry; uid: string }) {
  if (entry.kind !== "shapes") {
    if (entry.kind === "codex") return <CodexSvg uid={uid} />;
    if (entry.kind === "antigravity") return <AntigravitySvg uid={uid} />;
    return <KiroSvg uid={uid} />;
  }
  return (
    <svg
      aria-hidden="true"
      className="size-full"
      viewBox={entry.viewBox}
      fill={entry.stroke ? "none" : entry.tint ? "currentColor" : undefined}
      {...(entry.fillRule !== undefined && { fillRule: entry.fillRule })}
      {...(entry.stroke && {
        stroke: "currentColor",
        strokeWidth: 2,
        strokeLinecap: "round" as const,
        strokeLinejoin: "round" as const,
      })}
    >
      {entry.shapes.map((shape, index) => renderShape(shape, index))}
    </svg>
  );
}

/**
 * Leading bare SVG brand icon identifying which coding agent runs in an Inbox row or PaneCard header
 * (Decision 0062, aligned with herdr-app). Colored marks keep their brand colors; monochrome marks
 * tint with `fg-muted`. Unrecognized non-empty agents fall back to the generic Agent mark; missing
 * agents use `fallback` ("shell" for plain terminals, "agent" for reported Inbox entries).
 */
export function AgentMark({
  agent,
  fallback = "shell",
  size = "md",
  className,
  ...props
}: AgentMarkProps) {
  const uid = useId();
  const { entry, label } = resolveAgentIcon(agent, fallback);
  const toneClass = entry.id === "kimi" ? "text-fg" : entry.tint ? "text-fg-muted" : undefined;
  const decorative = props["aria-hidden"] === true || props["aria-hidden"] === "true";
  return (
    <span
      data-slot="pane-agent"
      data-agent={entry.id}
      {...(!decorative && { role: "img", "aria-label": label })}
      title={label}
      className={cn(
        "inline-grid flex-none place-items-center",
        SIZE_CLASS[size],
        toneClass,
        className,
      )}
      {...props}
    >
      <AgentSvg entry={entry} uid={uid} />
    </span>
  );
}
