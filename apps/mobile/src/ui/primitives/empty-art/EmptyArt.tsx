// The picture of an empty page (board EmptyArt, decision 0185), from the dots that all clients share.
import { emptyArtDots, type EmptyArtShape } from "@sigo/brand";
import Svg, { Circle } from "react-native-svg";

import { useResolvedTheme } from "../../../platform/theme/themeState.ts";

export function EmptyArt({
  shape,
  size,
}: {
  readonly shape: EmptyArtShape;
  readonly size: number;
}) {
  const theme = useResolvedTheme();
  return (
    <Svg
      accessible={false}
      width={size}
      height={size}
      // The ground of the mark runs on past its canvas, as in `emptyArtSvg`.
      viewBox={shape === "mark" ? "-15 -15 54 54" : "0 0 24 24"}
    >
      {emptyArtDots(shape, theme).map(({ x, y, r, fill, opacity }) => (
        <Circle key={`${x} ${y}`} cx={x} cy={y} r={r} fill={fill} fillOpacity={opacity} />
      ))}
    </Svg>
  );
}
