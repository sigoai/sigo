// Test double for `react-native-pager-view`: renders children and forwards props (tests invoke onPageSelected etc. directly).
import { createElement, type ReactNode } from "react";

function PagerView({ children, ...props }: { children?: ReactNode }) {
  return createElement("PagerView", props, children);
}

export default PagerView;
