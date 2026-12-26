import type { GalleryId } from "./catalog.ts";
import { accessTokenEntries } from "./entries/access-tokens.tsx";
import { actionEntries } from "./entries/actions.tsx";
import { addProviderEntries } from "./entries/add-provider.tsx";
import { botFreshStartEntries } from "./entries/bot-fresh-start.tsx";
import { botMaterialsEntries } from "./entries/bot-materials.tsx";
import { botModelSettingsEntries } from "./entries/bot-model-settings.tsx";
import { chatEntries } from "./entries/chat.tsx";
import { computerServiceEntries } from "./entries/computer-service.tsx";
import { connectorDialogEntries } from "./entries/connector-dialog.tsx";
import { connectorsPageEntries } from "./entries/connectors-page.tsx";
import { connectorEntries } from "./entries/connectors.tsx";
import { formEntries } from "./entries/forms.tsx";
import { layoutEntries } from "./entries/layout.tsx";
import { limitNoticeEntries } from "./entries/limit-notice.tsx";
import { modelNeededCardEntries } from "./entries/model-needed-card.tsx";
import { modelsPageEntries } from "./entries/models-page.tsx";
import { overlayEntries } from "./entries/overlays.tsx";
import { patternEntries } from "./entries/patterns.tsx";
import { statusPickerEntries } from "./entries/status-picker.tsx";
import { subTaskEntries } from "./entries/sub-tasks.tsx";
import { taskListViewEntries } from "./entries/task-list-views.tsx";
import { workspaceShareEntries } from "./entries/workspace-share.tsx";
import type { GalleryEntry } from "./entry.ts";

// Merge all groups into the full registry: every id in catalog must have exactly one page; missing pages fail tsc here.
export const GALLERY: Record<GalleryId, GalleryEntry> = {
  ...accessTokenEntries,
  ...actionEntries,
  ...addProviderEntries,
  ...botFreshStartEntries,
  ...botMaterialsEntries,
  ...botModelSettingsEntries,
  ...chatEntries,
  ...computerServiceEntries,
  ...connectorDialogEntries,
  ...connectorEntries,
  ...connectorsPageEntries,
  ...formEntries,
  ...layoutEntries,
  ...limitNoticeEntries,
  ...modelNeededCardEntries,
  ...modelsPageEntries,
  ...overlayEntries,
  ...patternEntries,
  ...statusPickerEntries,
  ...subTaskEntries,
  ...taskListViewEntries,
  ...workspaceShareEntries,
};
