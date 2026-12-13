// Workbench Tab bar and Pane area (MainCards board main region, roadmap track G). The active core is determined by the Space selected in the sidebar;
// the selected Tab, focused Pane, and expanded Pane are local view state kept in this layer, shared by the Tab bar, Panes, and shortcuts without writing to layout.
//
// This file is the public entry. The area frame and shell layers live in workbench-area.tsx, and the
// core workbench is composed from the scene, presentation, editing, pane action, navigation,
// arrangement, handler, focus, and view modules in this folder.
export { WorkbenchArea, WorkbenchLayer } from "./workbench-area.tsx";
