import { type Accessor, computed, nativeComponent, Text, View } from "nsh";
import type { LayoutShellSnapshot, ShellSnapshot } from "sigo-native";

import { PaneChrome } from "../chrome/PaneChrome.tsx";
import { workbenchTokens } from "../tokens.ts";

const SplitDivider = nativeComponent<{
  readonly splitId: string;
  readonly axis: "row" | "column";
  readonly dividerIndex: number;
}>("sigo.divider", {
  props: ["splitId", "axis", "dividerIndex"],
});

interface SplitTreePaneNode {
  readonly kind: "pane";
  readonly paneId: string;
  readonly weight: number;
}

interface SplitTreeContainerNode {
  readonly kind: "split";
  readonly id: string;
  readonly axis: "row" | "column";
  readonly weight: number;
  readonly children: readonly SplitTreeNode[];
}

type SplitTreeNode = SplitTreePaneNode | SplitTreeContainerNode;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseSplitNode(raw: unknown): SplitTreeNode | undefined {
  if (!isRecord(raw)) return undefined;
  const weight = typeof raw.weight === "number" && raw.weight > 0 ? raw.weight : 1;
  if (raw.kind === "pane" && typeof raw.paneId === "string" && raw.paneId.length > 0) {
    return { kind: "pane", paneId: raw.paneId, weight };
  }
  if (
    raw.kind === "split" &&
    typeof raw.id === "string" &&
    (raw.axis === "row" || raw.axis === "column") &&
    Array.isArray(raw.children)
  ) {
    const children: SplitTreeNode[] = [];
    for (const entry of raw.children) {
      const parsed = parseSplitNode(entry);
      if (parsed) children.push(parsed);
    }
    return { kind: "split", id: raw.id, axis: raw.axis, weight, children };
  }
  return undefined;
}

function parseActiveTree(jsonText: string): SplitTreeNode | undefined {
  if (jsonText.trim().length === 0) return undefined;
  try {
    return parseSplitNode(JSON.parse(jsonText));
  } catch {
    // Malformed or empty snapshot JSON renders empty workbench state cleanly.
    return undefined;
  }
}

function pruneUnmountedPanes(
  node: SplitTreeNode,
  mountedIds: ReadonlySet<string>,
): SplitTreeNode | undefined {
  if (node.kind === "pane") {
    return mountedIds.has(node.paneId) ? node : undefined;
  }
  const children: SplitTreeNode[] = [];
  for (const child of node.children) {
    const kept = pruneUnmountedPanes(child, mountedIds);
    if (kept) children.push(kept);
  }
  if (children.length === 0) return undefined;
  if (children.length === 1) return children[0];
  return { ...node, children };
}

export interface SplitTreeProps {
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly snapshot?: Accessor<ShellSnapshot>;
}

function SplitTreeNodeView(props: {
  readonly node: SplitTreeNode;
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly snapshot?: Accessor<ShellSnapshot>;
}) {
  const tokens = computed(() => workbenchTokens(props.layout().theme));
  if (props.node.kind === "pane") {
    return (
      <View style={{ flex: props.node.weight }} class="overflow-hidden">
        <PaneChrome
          paneId={props.node.paneId}
          layout={props.layout}
          {...(props.snapshot ? { snapshot: props.snapshot } : {})}
        />
      </View>
    );
  }
  const node = props.node;
  const isRow = node.axis === "row";
  return (
    <View
      testID={`split-container-${node.id}`}
      style={{
        flex: node.weight,
        flexDirection: isRow ? "row" : "column",
      }}
    >
      {node.children.map((child, i) => (
        <View
          style={{
            flex: child.weight,
            flexDirection: isRow ? "row" : "column",
          }}
        >
          <SplitTreeNodeView
            node={child}
            layout={props.layout}
            {...(props.snapshot ? { snapshot: props.snapshot } : {})}
          />
          {i + 1 < node.children.length ? (
            <SplitDivider
              testID={`split-divider-${node.id}-${i}`}
              splitId={node.id}
              axis={node.axis}
              dividerIndex={i}
              style={{
                width: isRow ? 6 : "100%",
                height: isRow ? "100%" : 6,
                backgroundColor: tokens().lineHair,
              }}
            />
          ) : null}
        </View>
      ))}
    </View>
  );
}

/**
 * Recursive split-tree renderer placing `PaneChrome` leaves and Sigo-owned native `sigo.divider`
 * AppKit drag handles (`DP-052`, `DP-073`, `DP-074`, `DP-076`).
 *
 * Continuous divider drags run natively inside AppKit + `CATransaction` without per-frame JS work.
 */
export function SplitTree(props: SplitTreeProps) {
  const tokens = computed(() => workbenchTokens(props.layout().theme));
  const treeKey = computed(() => props.layout().activeTreeJson);
  const mountedKey = computed(() =>
    props.snapshot
      ? props
          .snapshot()
          .panes.map((pane) => pane.paneId)
          .join("\0")
      : "",
  );

  return (
    <View testID="workbench-split-tree" class="flex-1">
      {() => {
        const parsed = parseActiveTree(treeKey());
        const mountedRaw = mountedKey();
        const mountedIds =
          props.snapshot && mountedRaw.length > 0 ? new Set(mountedRaw.split("\0")) : undefined;
        const tree = parsed && mountedIds ? pruneUnmountedPanes(parsed, mountedIds) : parsed;
        if (!tree) {
          return (
            <View testID="workbench-empty-state" class="flex-1 items-center justify-center gap-2">
              <Text style={{ color: tokens().fg }}>No open terminals</Text>
              <Text style={{ color: tokens().fgMuted }}>
                Create a terminal or Space from the header menu.
              </Text>
            </View>
          );
        }
        return (
          <SplitTreeNodeView
            node={tree}
            layout={props.layout}
            {...(props.snapshot ? { snapshot: props.snapshot } : {})}
          />
        );
      }}
    </View>
  );
}
