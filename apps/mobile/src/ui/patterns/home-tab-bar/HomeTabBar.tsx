import { ExpoRoot } from "expo-router";
import { useState } from "react";

import { HomeTabContext, type HomeTabBarProps } from "./homeTabContext.ts";
import { homeTabRoutes } from "./route-context.js";

// ExpoRoot caches the route tree by linking reference; keep it stable across Inbox stream refreshes to avoid remounting tabs.
const linking = {};

function tabLocation(selected: HomeTabBarProps["selected"]): string {
  if (selected === "bots") return "/bots";
  if (selected === "computers") return "/computers";
  return "/";
}

/** NativeTabs container matching Sigla: delegates native material, selection state, sizing, and interaction to the OS. */
export function HomeTabBar(props: HomeTabBarProps) {
  const [location] = useState(() => tabLocation(props.selected));
  return (
    <HomeTabContext value={props}>
      <ExpoRoot context={homeTabRoutes} location={location} linking={linking} />
    </HomeTabContext>
  );
}
