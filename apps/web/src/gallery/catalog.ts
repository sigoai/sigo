// Component Gallery catalog (SIGO-136): each entry is a page rendering all states of a UI library component.
// This file is React-free; Playwright (tooling/tests/gallery.spec.ts) reads it directly to enumerate pages;
// page implementations live in registry.tsx and match by id 1-to-1 (missing or extra pages fail tsc).

export const GALLERY_THEMES = ["light", "dark"] as const;
export type GalleryTheme = (typeof GALLERY_THEMES)[number];

/**
 * `open`: for overlays without a controlled `open` prop (context menu, date picker), opened by Playwright before taking screenshots:
 * `click` clicks the first button inside `[data-gallery-trigger]`, and `contextmenu` right-clicks `[data-gallery-trigger]` itself.
 */
export interface GalleryEntryMeta {
  readonly id: string;
  readonly title: string;
  readonly open?: "click" | "contextmenu";
}

export const GALLERY_ENTRIES = [
  { id: "accordion", title: "Accordion" },
  { id: "alert", title: "Alert" },
  { id: "alert-dialog", title: "AlertDialog" },
  { id: "flat-alert-dialog", title: "FlatAlertDialogContent" },
  { id: "aspect-ratio", title: "AspectRatio" },
  { id: "auto-height", title: "AutoHeight" },
  { id: "avatar", title: "Avatar" },
  { id: "badge", title: "Badge" },
  { id: "bot-avatar", title: "BotAvatar" },
  { id: "bot-decision-card", title: "BotDecisionCard" },
  { id: "bot-lend-card", title: "BotLendCard" },
  { id: "brand-mark", title: "BrandMark" },
  { id: "breadcrumb", title: "Breadcrumb" },
  { id: "button", title: "Button" },
  { id: "button-group", title: "ButtonGroup" },
  { id: "calendar", title: "Calendar" },
  { id: "card", title: "Card" },
  { id: "carousel", title: "Carousel" },
  { id: "chat-card", title: "Chat Bottom Card" },
  { id: "chat-composer-commands", title: "ChatComposer Commands and Skills Menu" },
  { id: "chat-composer-plus", title: "ChatComposer Plus Menu", open: "click" },
  { id: "chat-thread", title: "ChatThread" },
  { id: "checkbox", title: "Checkbox" },
  { id: "collapsible", title: "Collapsible" },
  { id: "command", title: "Command" },
  { id: "command-dialog", title: "CommandDialog" },
  { id: "context-menu", title: "ContextMenu", open: "contextmenu" },
  { id: "date-picker", title: "DatePicker" },
  { id: "date-picker-open", title: "DatePicker Open", open: "click" },
  { id: "dialog", title: "Dialog" },
  { id: "flat-dialog", title: "FlatDialogContent" },
  { id: "direction", title: "DirectionProvider" },
  { id: "drawer", title: "Drawer" },
  { id: "dropdown-menu", title: "DropdownMenu" },
  { id: "empty", title: "Empty" },
  { id: "field", title: "Field" },
  { id: "form", title: "Form" },
  { id: "hover-card", title: "HoverCard" },
  { id: "icon", title: "Icon" },
  { id: "input", title: "Input" },
  { id: "input-group", title: "InputGroup" },
  { id: "input-otp", title: "InputOTP" },
  { id: "item", title: "Item" },
  { id: "kbd", title: "Kbd" },
  { id: "label", title: "Label" },
  { id: "lend-dialog", title: "LendDialog" },
  { id: "limit-notice", title: "LimitNotice" },
  { id: "menubar", title: "Menubar" },
  { id: "message-composer", title: "MessageComposer" },
  { id: "native-select", title: "NativeSelect" },
  { id: "navigation-menu", title: "NavigationMenu" },
  { id: "number-field", title: "NumberField" },
  { id: "pagination", title: "Pagination" },
  { id: "popover", title: "Popover" },
  { id: "portal-container", title: "PortalContainerProvider" },
  { id: "progress", title: "Progress" },
  { id: "radio-group", title: "RadioGroup" },
  { id: "ratio-slider", title: "RatioSlider" },
  { id: "resizable", title: "Resizable" },
  { id: "scroll-area", title: "ScrollArea" },
  { id: "segmented-toggle-group", title: "SegmentedToggleGroup" },
  { id: "select", title: "Select" },
  { id: "select-open", title: "Select Open" },
  { id: "flat-select-open", title: "FlatSelectTrigger (open)" },
  { id: "separator", title: "Separator" },
  { id: "sheet", title: "Sheet" },
  { id: "sidebar", title: "Sidebar" },
  { id: "skeleton", title: "Skeleton" },
  { id: "slider", title: "Slider" },
  { id: "initial-tile", title: "InitialTile" },
  { id: "spinner", title: "Spinner" },
  { id: "split-sidebar", title: "SplitSidebar" },
  { id: "status-badge", title: "StatusDot / StatusLabel" },
  { id: "status-picker", title: "StatusPicker" },
  { id: "switch", title: "Switch" },
  { id: "tabs", title: "Tabs" },
  { id: "task-list-views", title: "Task List Views" },
  { id: "task-sub-tasks", title: "Task Sub-tasks" },
  { id: "task-sub-task-dialog", title: "Task Sub-task Dialog" },
  { id: "textarea", title: "Textarea" },
  { id: "toaster", title: "Toaster" },
  { id: "toggle", title: "Toggle" },
  { id: "toggle-group", title: "ToggleGroup" },
  { id: "tooltip", title: "Tooltip" },
  { id: "unread-title", title: "UnreadTitle" },
  { id: "data-table", title: "DataTable" },
  { id: "empty-page", title: "EmptyPage" },
  { id: "empty-state", title: "EmptyState" },
  { id: "filter-bar", title: "FilterBar" },
  { id: "list-row", title: "ListRow" },
  { id: "page-header", title: "PageHeader" },
  { id: "panel", title: "Panel" },
  { id: "settings", title: "Settings" },
  { id: "access-tokens", title: "Personal access tokens" },
  { id: "access-token-create", title: "Create Personal access token" },
  { id: "access-token-create-limit", title: "Create Personal access token: No expiry at limit" },
  { id: "access-token-created", title: "Copy your new token" },
  { id: "access-token-revoke", title: "Revoke Personal access token" },
  { id: "add-provider", title: "Add provider" },
  { id: "bot-fresh-start", title: "Bot fresh start" },
  { id: "bot-fresh-start-waiting", title: "Bot fresh start: Waiting" },
  { id: "bot-fresh-start-failed", title: "Bot fresh start: Failed" },
  { id: "bot-materials", title: "Bot home" },
  { id: "bot-model-settings", title: "Bot model settings" },
  { id: "model-needed-card", title: "ModelNeededCard" },
  { id: "computer-service", title: "Settings · This computer" },
  { id: "models-page", title: "Settings · Models" },
  { id: "workspace-share", title: "WorkspaceSharePopover" },
] as const satisfies readonly GalleryEntryMeta[];

export type GalleryId = (typeof GALLERY_ENTRIES)[number]["id"];

/** Gallery page URL (relative to site root). */
export function galleryPath(id: GalleryId, theme: GalleryTheme): string {
  return `/gallery.html?entry=${id}&theme=${theme}`;
}
