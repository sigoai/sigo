// Whoever does the work, by their own mark (board MarkIcon, rule T4): a coding agent's logo, or the terminal glyph.
// Colored logos keep their colors; the others take `fg-muted`.
import {
  ANTIGRAVITY_BLOBS,
  ANTIGRAVITY_MASK,
  CODEX_PATH,
  CODEX_STOPS,
  KIRO_BODY,
  KIRO_BODY_FILL,
  KIRO_EYE_FILL,
  KIRO_EYES,
  KIRO_TILE,
  resolveAgentIcon,
  type AgentIconEntry,
  type AgentIconShape,
} from "@sigo/agent-icons";
import { useId } from "react";
import { View } from "react-native";
import Svg, {
  Defs,
  FeGaussianBlur,
  Filter,
  G,
  LinearGradient,
  Mask,
  Path,
  Polygon,
  Rect,
  Stop,
} from "react-native-svg";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";

/** The marks drawn with gradients and blur, as one gray shape: iOS has no grayscale filter for a view. */
const SILHOUETTE = { codex: CODEX_PATH, antigravity: ANTIGRAVITY_MASK, kiro: KIRO_BODY } as const;

function Codex({ id }: { readonly id: string }) {
  return (
    <>
      <Defs>
        <LinearGradient id={id} gradientUnits="userSpaceOnUse" x1="12" x2="12" y1="3" y2="21">
          {CODEX_STOPS.map(({ offset, color }) => (
            <Stop key={offset} offset={offset} stopColor={color} />
          ))}
        </LinearGradient>
      </Defs>
      <Path d={CODEX_PATH} fill={`url(#${id})`} />
    </>
  );
}

function Antigravity({ id }: { readonly id: string }) {
  return (
    <>
      <Defs>
        <Mask id={id} maskUnits="userSpaceOnUse" x="0" y="1" width="24" height="23">
          <Path d={ANTIGRAVITY_MASK} fill={KIRO_BODY_FILL} />
        </Mask>
        {ANTIGRAVITY_BLOBS.map((blob) => (
          <Filter
            key={blob.id}
            id={`${id}-${blob.id}`}
            filterUnits="userSpaceOnUse"
            x={blob.x}
            y={blob.y}
            width={blob.width}
            height={blob.height}
          >
            <FeGaussianBlur stdDeviation={blob.blur} />
          </Filter>
        ))}
      </Defs>
      <G mask={`url(#${id})`}>
        {ANTIGRAVITY_BLOBS.map((blob) => (
          <G key={blob.id} filter={`url(#${id}-${blob.id})`}>
            <Path d={blob.d} fill={blob.fill} />
          </G>
        ))}
      </G>
    </>
  );
}

function Kiro() {
  return (
    <>
      <Rect
        width={KIRO_TILE.size}
        height={KIRO_TILE.size}
        rx={KIRO_TILE.radius}
        fill={KIRO_TILE.color}
      />
      <Path d={KIRO_BODY} fill={KIRO_BODY_FILL} />
      {KIRO_EYES.map((eye) => (
        <Path key={eye} d={eye} fill={KIRO_EYE_FILL} />
      ))}
    </>
  );
}

function Shape({ shape }: { readonly shape: AgentIconShape }) {
  if (shape.tag === "path") return <Path {...shape} />;
  if (shape.tag === "rect") return <Rect {...shape} />;
  return <Polygon {...shape} />;
}

function viewBoxOf(entry: AgentIconEntry): string {
  if (entry.kind === "shapes") return entry.viewBox;
  if (entry.kind === "codex") return "2 2 20 20";
  return entry.kind === "kiro" ? `0 0 ${KIRO_TILE.size} ${KIRO_TILE.size}` : "0 0 24 24";
}

export function AgentMark({
  agent,
  quiet = false,
  size = 24,
}: {
  /** What the agent reports as its program (`claude`, `codex`); null for a plain terminal. */
  readonly agent: string | null;
  /** Out of reach: gray and half as strong. */
  readonly quiet?: boolean;
  /** The edge in px: 24 in a row, 26 on the first page of the phone. */
  readonly size?: number;
}) {
  const colors = useThemeColors();
  const id = useId();
  const { entry } = resolveAgentIcon(agent);
  const tint = entry.id === "kimi" ? colors.fg : colors.fgMuted;
  return (
    <View
      accessible={false}
      testID={`agent-mark-${entry.id}`}
      style={{
        width: size,
        height: size,
        opacity: quiet ? 0.5 : 1,
      }}
    >
      <Svg
        width={size}
        height={size}
        viewBox={viewBoxOf(entry)}
        color={tint}
        {...(entry.kind === "shapes" && entry.stroke
          ? {
              fill: "none",
              stroke: tint,
              strokeWidth: 1.7,
              strokeLinecap: "round",
              strokeLinejoin: "round",
            }
          : entry.tint && { fill: tint })}
      >
        {quiet && entry.kind !== "shapes" && <Path d={SILHOUETTE[entry.kind]} fill={tint} />}
        {!quiet && entry.kind === "codex" && <Codex id={id} />}
        {!quiet && entry.kind === "antigravity" && <Antigravity id={id} />}
        {!quiet && entry.kind === "kiro" && <Kiro />}
        {entry.kind === "shapes" &&
          entry.shapes.map((shape) => (
            <Shape
              key={JSON.stringify(shape)}
              shape={
                quiet && shape.fill !== undefined && shape.fill !== "none"
                  ? { ...shape, fill: tint }
                  : shape
              }
            />
          ))}
      </Svg>
    </View>
  );
}
