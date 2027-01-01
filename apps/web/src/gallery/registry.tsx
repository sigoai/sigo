import type { GalleryId } from "./catalog.ts";
import { accessTokenEntries } from "./entries/access-tokens.tsx";
import { actionEntries } from "./entries/actions.tsx";
import { addProviderEntries } from "./entries/add-provider.tsx";
import { agentRequestEntries } from "./entries/agent-request-card.tsx";
import { botAnsweringEntries } from "./entries/bot-answering.tsx";
import { botAttachmentTrayEntries } from "./entries/bot-attachment-tray.tsx";
import { botAttachmentsEntries } from "./entries/bot-attachments.tsx";
import { botFreshStartEntries } from "./entries/bot-fresh-start.tsx";
import { botMaterialsEntries } from "./entries/bot-materials.tsx";
import { botMessageEntries } from "./entries/bot-message.tsx";
import { botModelSettingsEntries } from "./entries/bot-model-settings.tsx";
import { botProposalEntries } from "./entries/bot-proposal-card.tsx";
import { botReplySummaryEntries } from "./entries/bot-reply-summary.tsx";
import { botReplyEntries } from "./entries/bot-reply.tsx";
import { chatEntries } from "./entries/chat.tsx";
import { commentEntries } from "./entries/comments.tsx";
import { computerServiceEntries } from "./entries/computer-service.tsx";
import { connectorCardEntries } from "./entries/connector-card.tsx";
import { connectorDialogEntries } from "./entries/connector-dialog.tsx";
import { connectorsPageEntries } from "./entries/connectors-page.tsx";
import { connectorEntries } from "./entries/connectors.tsx";
import { earlierVersionsEntries } from "./entries/earlier-versions.tsx";
import { formEntries } from "./entries/forms.tsx";
import { layoutEntries } from "./entries/layout.tsx";
import { lendingEntries } from "./entries/lending.tsx";
import { limitNoticeEntries } from "./entries/limit-notice.tsx";
import { modelNeededCardEntries } from "./entries/model-needed-card.tsx";
import { modelsPageEntries } from "./entries/models-page.tsx";
import { overlayEntries } from "./entries/overlays.tsx";
import { patternEntries } from "./entries/patterns.tsx";
import { qrCodeEntries } from "./entries/qr-code.tsx";
import { reviewCardEntries } from "./entries/review-card.tsx";
import { statusPickerEntries } from "./entries/status-picker.tsx";
import { subTaskEntries } from "./entries/sub-tasks.tsx";
import { taskActivityEntries } from "./entries/task-activity.tsx";
import { taskListViewEntries } from "./entries/task-list-views.tsx";
import { versionPreviewEntries } from "./entries/version-preview.tsx";
import { workspaceShareEntries } from "./entries/workspace-share.tsx";
import { workspaceSyncStoppedEntries } from "./entries/workspace-sync-stopped.tsx";
import type { GalleryEntry } from "./entry.ts";

// Merge all groups into the full registry: every id in catalog must have exactly one page; missing pages fail tsc here.
export const GALLERY: Record<GalleryId, GalleryEntry> = {
  ...accessTokenEntries,
  ...actionEntries,
  ...addProviderEntries,
  ...botAnsweringEntries,
  ...botAttachmentsEntries,
  ...botMessageEntries,
  ...botAttachmentTrayEntries,
  ...botReplySummaryEntries,
  ...botFreshStartEntries,
  ...botMaterialsEntries,
  ...botModelSettingsEntries,
  ...botProposalEntries,
  ...botReplyEntries,
  ...chatEntries,
  ...commentEntries,
  ...computerServiceEntries,
  ...connectorDialogEntries,
  ...connectorEntries,
  ...connectorsPageEntries,
  ...earlierVersionsEntries,
  ...formEntries,
  ...layoutEntries,
  ...lendingEntries,
  ...limitNoticeEntries,
  ...modelNeededCardEntries,
  ...modelsPageEntries,
  ...overlayEntries,
  ...patternEntries,
  ...qrCodeEntries,
  ...reviewCardEntries,
  ...agentRequestEntries,
  ...connectorCardEntries,
  ...statusPickerEntries,
  ...subTaskEntries,
  ...taskActivityEntries,
  ...taskListViewEntries,
  ...workspaceSyncStoppedEntries,
  ...versionPreviewEntries,
  ...workspaceShareEntries,
};
