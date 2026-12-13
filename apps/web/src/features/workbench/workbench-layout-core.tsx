// Composition root for one mounted core workbench. Scene state is derived first, then presentation,
// editing, pane actions, navigation, arrangement, handlers, and focus publication, each in its own
// module. The view renders the public surface; behavior and hook order match the original component.
import { useWorkbenchScene, type WorkbenchCoreProps } from "./workbench-layout-scene.ts";
import { useWorkbenchPresentation } from "./workbench-layout-presentation.ts";
import { useLayoutEditing } from "./workbench-layout-editing.ts";
import { useWorkbenchPanes } from "./workbench-layout-panes.ts";
import { useWorkbenchSpaces } from "./workbench-layout-spaces.ts";
import { useWorkbenchNavigation } from "./workbench-layout-navigation.ts";
import { useWorkbenchArrangement } from "./workbench-layout-arrangement.tsx";
import { useWorkbenchPaneHandlers } from "./workbench-layout-handlers.ts";
import { useWorkbenchFocus } from "./workbench-layout-focus.ts";
import { WorkbenchLayoutView } from "./workbench-layout-view.tsx";

export function CoreWorkbenchArea(props: WorkbenchCoreProps) {
  const scene = useWorkbenchScene(props);
  useWorkbenchPresentation(scene);
  const editing = useLayoutEditing(scene);
  const panes = useWorkbenchPanes(scene, editing);
  const spaces = useWorkbenchSpaces(scene, editing);
  const navigation = useWorkbenchNavigation(scene, editing, panes, spaces);
  const arrangement = useWorkbenchArrangement(scene, editing, navigation, spaces);
  const handlers = useWorkbenchPaneHandlers(scene, editing, panes, navigation, arrangement);
  const focus = useWorkbenchFocus(scene);
  return (
    <WorkbenchLayoutView
      scene={scene}
      editing={editing}
      panes={panes}
      navigation={navigation}
      spaces={spaces}
      arrangement={arrangement}
      handlers={handlers}
      focus={focus}
    />
  );
}
