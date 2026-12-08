import * as React from "react";

interface IconSymbol {
  id: string;
  viewBox: string;
}

export interface IconProps extends React.SVGProps<SVGSVGElement> {
  /** SVG component (default import from Vite + vite-plugin-svgr) or legacy sprite symbol `{ id, viewBox }`. */
  icon: unknown;
  className?: string;
}

/**
 * Dual-shape icon adapter: accepts SVG components for new code and sprite symbols for legacy scaffolding.
 * Sigo does not currently configure svgr, so callers can pass lucide components or `{ id, viewBox }` directly.
 */
const Icon = React.forwardRef<SVGSVGElement, IconProps>(function Icon({ icon, ...rest }, ref) {
  const isComponent =
    typeof icon === "function" || (typeof icon === "object" && icon !== null && "$$typeof" in icon);
  if (isComponent) {
    const SvgComp = icon as React.ForwardRefExoticComponent<
      React.SVGProps<SVGSVGElement> & React.RefAttributes<SVGSVGElement>
    >;
    return <SvgComp ref={ref} {...rest} />;
  }
  const sym = icon as IconSymbol;
  return (
    <svg ref={ref} viewBox={sym.viewBox} {...rest}>
      <use xlinkHref={`#${sym.id}`} />
    </svg>
  );
});

export { Icon };
