// Capture screen for design conformance: shows one Gallery state, alone, horizontally centred at a fixed inset the conformance tooling can crop
// (protocol in gallery-capture.ts and tooling/design/src/simulator-source.ts). Dev builds only, like the Gallery.
import { useEffect } from "react";
import { Appearance, LogBox, StatusBar, StyleSheet, useWindowDimensions, View } from "react-native";

import type { CaptureRequest } from "./gallery-capture.ts";
import { matchGalleryLabel } from "./gallery-capture.ts";
import { GALLERY_GROUPS, StateBoundary } from "./gallery-screen.tsx";

/** Points between the top edge and the state; the tooling derives the device scale from it. */
const CAPTURE_INSET = 20;

function findState(component: string, state: string) {
  const entry = GALLERY_GROUPS.flatMap((group) => group.entries).find(
    (candidate) => candidate.component === component,
  );
  if (entry === undefined) return undefined;
  const label = matchGalleryLabel(
    entry.states.map((candidate) => candidate.label),
    state,
  );
  return entry.states.find((candidate) => candidate.label === label);
}

export function GalleryCaptureScreen({ request }: { readonly request: CaptureRequest }) {
  const scheme = request.kind === "state" ? request.scheme : undefined;
  useEffect(() => {
    if (scheme !== undefined) Appearance.setColorScheme(scheme);
  }, [scheme]);
  useEffect(() => () => Appearance.setColorScheme("unspecified"), []);
  // Developer warnings stay in Metro's log and out of the photographed state.
  useEffect(() => {
    LogBox.ignoreAllLogs(true);
    return () => LogBox.ignoreAllLogs(false);
  }, []);

  const screenWidth = useWindowDimensions().width;
  const state = request.kind === "state" ? findState(request.component, request.state) : undefined;
  const noMatch = request.kind === "state" && state === undefined;
  return (
    <View style={[styles.fill, noMatch ? styles.noMatch : styles.chroma]}>
      <StatusBar hidden />
      {request.kind === "state" && state !== undefined && (
        <View
          key={`${request.component} ${state.label} ${request.scheme}`}
          className="bg-surface-canvas"
          style={[
            styles.frame,
            request.width === undefined ? null : { width: Math.min(request.width, screenWidth) },
          ]}
        >
          <StateBoundary id={`${request.component}-${state.label}`}>{state.render()}</StateBoundary>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  frame: { marginTop: CAPTURE_INSET, alignSelf: "center" },
  // oxlint-disable-next-line sigo/shell-visual-literal -- protocol colour the conformance tooling reads, not a design value
  chroma: { backgroundColor: "#FF00FF" },
  // oxlint-disable-next-line sigo/shell-visual-literal -- protocol colour the conformance tooling reads, not a design value
  noMatch: { backgroundColor: "#00FFFF" },
});
