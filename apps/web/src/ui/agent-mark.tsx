import { useId } from "react";
import type * as React from "react";

import {
  resolveAgentIcon,
  type AgentIconEntry,
  type AgentIconShape,
} from "./agent-icons/catalog.ts";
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

const ANTIGRAVITY_BLOBS = [
  {
    id: "1",
    d: "M-1.018-3.992c-.408 3.591 2.686 6.89 6.91 7.37 4.225.48 7.98-2.043 8.387-5.633.408-3.59-2.686-6.89-6.91-7.37-4.225-.479-7.98 2.043-8.387 5.633z",
    fill: "#FFE432",
    x: -3.288,
    y: -11.917,
    width: 19.838,
    height: 17.587,
    blur: 1.117,
  },
  {
    id: "2",
    d: "M15.269 7.747c1.058 4.557 5.691 7.374 10.348 6.293 4.657-1.082 7.575-5.653 6.516-10.21-1.058-4.556-5.691-7.374-10.348-6.292-4.657 1.082-7.575 5.653-6.516 10.21z",
    fill: "#FC413D",
    x: 4.251,
    y: -13.493,
    width: 38.9,
    height: 38.565,
    blur: 5.4,
  },
  {
    id: "3",
    d: "M-12.443 10.804c1.338 4.703 7.36 7.11 13.453 5.378 6.092-1.733 9.947-6.95 8.61-11.652C8.282-.173 2.26-2.58-3.833-.848-9.925.884-13.78 6.1-12.443 10.804z",
    fill: "#00B95C",
    x: -21.889,
    y: -10.592,
    width: 40.955,
    height: 36.517,
    blur: 4.591,
  },
  {
    id: "4",
    d: "M-12.443 10.804c1.338 4.703 7.36 7.11 13.453 5.378 6.092-1.733 9.947-6.95 8.61-11.652C8.282-.173 2.26-2.58-3.833-.848-9.925.884-13.78 6.1-12.443 10.804z",
    fill: "#00B95C",
    x: -21.889,
    y: -10.592,
    width: 40.955,
    height: 36.517,
    blur: 4.591,
  },
  {
    id: "5",
    d: "M-7.608 14.703c3.352 3.424 9.126 3.208 12.896-.483 3.77-3.69 4.108-9.459.756-12.883C2.69-2.087-3.083-1.871-6.853 1.82c-3.77 3.69-4.108 9.458-.755 12.883z",
    fill: "#00B95C",
    x: -19.099,
    y: -10.278,
    width: 36.632,
    height: 36.595,
    blur: 4.591,
  },
  {
    id: "6",
    d: "M9.932 27.617c1.04 4.482 5.384 7.303 9.7 6.3 4.316-1.002 6.971-5.448 5.93-9.93-1.04-4.483-5.384-7.304-9.7-6.301-4.316 1.002-6.971 5.448-5.93 9.93z",
    fill: "#3186FF",
    x: 0.981,
    y: 8.758,
    width: 33.533,
    height: 34.087,
    blur: 4.363,
  },
  {
    id: "7",
    d: "M2.572-8.185C.392-3.329 2.778 2.472 7.9 4.771c5.122 2.3 11.042.227 13.222-4.63 2.18-4.855-.205-10.656-5.327-12.955-5.122-2.3-11.042-.227-13.222 4.63z",
    fill: "#FBBC04",
    x: -6.143,
    y: -21.659,
    width: 35.978,
    height: 35.276,
    blur: 3.954,
  },
  {
    id: "8",
    d: "M-3.267 38.686c-5.277-2.072 3.742-19.117 5.984-24.83 2.243-5.712 8.34-8.664 13.616-6.592 5.278 2.071 11.533 13.482 9.29 19.195-2.242 5.713-23.613 14.298-28.89 12.227z",
    fill: "#3186FF",
    x: -11.96,
    y: -0.46,
    width: 45.114,
    height: 46.523,
    blur: 3.531,
  },
  {
    id: "9",
    d: "M28.71 17.471c-1.413 1.649-5.1.808-8.236-1.878-3.135-2.687-4.531-6.201-3.118-7.85 1.412-1.649 5.1-.808 8.235 1.878s4.532 6.2 3.119 7.85z",
    fill: "#749BFF",
    x: 10.485,
    y: 0.58,
    width: 25.094,
    height: 24.054,
    blur: 3.159,
  },
  {
    id: "10",
    d: "M18.163 9.077c5.81 3.93 12.502 4.19 14.946.577 2.443-3.612-.287-9.727-6.098-13.658-5.81-3.931-12.502-4.19-14.946-.577-2.443 3.612.287 9.727 6.098 13.658z",
    fill: "#FC413D",
    x: 5.833,
    y: -12.467,
    width: 33.508,
    height: 30.007,
    blur: 2.669,
  },
  {
    id: "11",
    d: "M-.915 2.684c-1.44 3.473-.97 6.967 1.05 7.804 2.02.837 4.824-1.3 6.264-4.772 1.44-3.473.97-6.967-1.05-7.804-2.02-.837-4.824 1.3-6.264 4.772z",
    fill: "#FFEE48",
    x: -8.355,
    y: -8.876,
    width: 22.194,
    height: 26.151,
    blur: 3.303,
  },
] as const;

function CodexSvg({ uid }: { uid: string }) {
  const gradId = `${uid}-codex-grad`;
  // Outer white tile from the upstream SVG is omitted so the blue-purple mark sits bare on both dark and light themes.
  return (
    <svg aria-hidden="true" className="size-full" viewBox="2 2 20 20">
      <path
        d="M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z"
        fill={`url(#${gradId})`}
      />
      <defs>
        <linearGradient id={gradId} gradientUnits="userSpaceOnUse" x1="12" x2="12" y1="3" y2="21">
          <stop stopColor="#B1A7FF" />
          <stop offset=".5" stopColor="#7A9DFF" />
          <stop offset="1" stopColor="#3941FF" />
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
        <path
          d="M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z"
          fill="#fff"
        />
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
      <rect width="1200" height="1200" rx="260" fill="#9046FF" />
      <mask
        id={maskId}
        style={{ maskType: "luminance" }}
        maskUnits="userSpaceOnUse"
        x="272"
        y="202"
        width="655"
        height="796"
      >
        <path d="M926.578 202.793H272.637V997.857H926.578V202.793Z" fill="white" />
      </mask>
      <g mask={`url(#${maskId})`}>
        <path
          d="M398.554 818.914C316.315 1001.03 491.477 1046.74 620.672 940.156C658.687 1059.66 801.052 970.473 852.234 877.795C964.787 673.567 919.318 465.357 907.64 422.374C827.637 129.443 427.623 128.946 358.8 423.865C342.651 475.544 342.402 534.18 333.458 595.051C328.986 625.86 325.507 645.488 313.83 677.785C306.873 696.424 297.68 712.819 282.773 740.645C259.915 783.881 269.604 867.113 387.87 823.883L399.051 818.914H398.554Z"
          fill="white"
        />
        <path
          d="M636.123 549.353C603.328 549.353 598.359 510.097 598.359 486.742C598.359 465.623 602.086 448.977 609.293 438.293C615.504 428.852 624.697 424.131 636.123 424.131C647.555 424.131 657.492 428.852 664.447 438.541C672.398 449.474 676.623 466.12 676.623 486.742C676.623 525.998 661.471 549.353 636.375 549.353H636.123Z"
          fill="black"
        />
        <path
          d="M771.24 549.353C738.445 549.353 733.477 510.097 733.477 486.742C733.477 465.623 737.203 448.977 744.41 438.293C750.621 428.852 759.814 424.131 771.24 424.131C782.672 424.131 792.609 428.852 799.564 438.541C807.516 449.474 811.74 466.12 811.74 486.742C811.74 525.998 796.588 549.353 771.492 549.353H771.24Z"
          fill="black"
        />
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
