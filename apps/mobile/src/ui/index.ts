// Single public entrypoint for ui: external callers must `import { ... } from "../ui/index.ts"` instead of deep-importing subdirectories.
// foundation: token consumption surface (hit targets / radius / motion / tone / platform checks).
export { hitSlopFor, verticalHitSlop, MIN_HIT_TARGET } from "./foundation/hitTarget.ts";
export { capsule, capsuleShape, concentric, RAD } from "./foundation/radius.ts";
export { motionDurations, motionEasings } from "./foundation/motionTokens.ts";
export { COLUMN_WIDTH, useColumnWidth } from "./foundation/columnWidth.ts";
export { READING_COLUMN } from "./foundation/readingColumn.ts";
export { surfaceFade } from "./foundation/surfaceFade.ts";
export { toneClass, type TextTone } from "./foundation/toneClass.ts";
export { supportsLiquidGlass, type PlatformInfo } from "./foundation/liquidGlass.ts";

// primitives: purely visual, zero business logic.
export { Button } from "./primitives/button/Button.tsx";
export { Card, type CardPadding, type CardRadius } from "./primitives/card/Card.tsx";
export { Icon } from "./primitives/icon/Icon.tsx";
export type { IconProps } from "./primitives/icon/iconProps.ts";
export { ICON_SF_SYMBOLS, type IconName } from "./foundation/iconName.ts";
export { GoogleMark } from "./primitives/google-mark/GoogleMark.tsx";
export { Spinner, type SpinnerTone } from "./primitives/spinner/Spinner.tsx";
export { Tag, type TagTone } from "./primitives/tag/Tag.tsx";
export { Divider } from "./primitives/divider/Divider.tsx";
export { WorkingText } from "./primitives/working-text/WorkingText.tsx";
export { Skeleton, SkeletonBlocks } from "./primitives/skeleton/Skeleton.tsx";
export { skeletonSlotKeys } from "./primitives/skeleton/skeletonSlotKeys.ts";
export { Input, type InputProps } from "./primitives/input/Input.tsx";
export { Checkbox } from "./primitives/checkbox/Checkbox.tsx";
export { Chip } from "./primitives/chip/Chip.tsx";
export { DropButton } from "./primitives/drop-button/DropButton.tsx";
export { FieldError } from "./primitives/field-error/FieldError.tsx";
export { Segmented } from "./primitives/segmented/Segmented.tsx";
export { TimePicker } from "./primitives/time-picker/TimePicker.tsx";
export { Slider } from "./primitives/slider/Slider.tsx";
export { Toggle } from "./primitives/toggle/Toggle.tsx";
export { LineTabs, type LineTabSize } from "./primitives/line-tabs/LineTabs.tsx";
export { useLineTabsIndicator } from "./primitives/line-tabs/useLineTabsIndicator.ts";
export {
  PillTabs,
  type PillTabsOverflow,
  type PillTabsRole,
  type PillTabsSize,
  type PillTabsVariant,
} from "./primitives/pill-tabs/PillTabs.tsx";
export { IconButton, type IconButtonProps } from "./primitives/icon-button/IconButton.tsx";
export { GlassIconButton } from "./primitives/glass-icon-button/GlassIconButton.tsx";
export { HeaderCapsuleButton } from "./primitives/header-capsule-button/HeaderCapsuleButton.tsx";
export {
  GlassBackdrop,
  type GlassBackdropShape,
} from "./primitives/glass-backdrop/GlassBackdrop.tsx";

// Track D (SIGO-87): status badge, unread title, Space tile, terminal key cap.
export {
  STATUS_LABEL,
  StatusDot,
  StatusLabel,
  statusColor,
  type Status,
} from "./primitives/status-badge/StatusBadge.tsx";
export {
  UNREAD_LABEL,
  UnreadTitle,
  unreadLabel,
  unreadTitleClassName,
} from "./primitives/unread-title/UnreadTitle.tsx";
export { AgentMark } from "./primitives/agent-mark/AgentMark.tsx";
export { EmptyArt } from "./primitives/empty-art/EmptyArt.tsx";
export { TabLight } from "./primitives/tab-light/TabLight.tsx";
export { useGroupedGround } from "./foundation/groupedGround.ts";
export { PersonMark } from "./primitives/person-mark/PersonMark.tsx";
export { SpaceMark } from "./primitives/space-mark/SpaceMark.tsx";
export {
  ConnectorMark,
  type ConnectorMarkProps,
} from "./primitives/connector-mark/ConnectorMark.tsx";
export { StateMark, type AgentMarkState } from "./primitives/state-mark/StateMark.tsx";
export { InitialTile } from "./primitives/initial-tile/InitialTile.tsx";
export {
  BotAvatar,
  type BotAvatarProps,
  type BotAvatarSize,
} from "./primitives/bot-avatar/BotAvatar.tsx";
export { initialTileTone, type InitialTileTone } from "@sigo/design-tokens";
export { KeyCap } from "./primitives/key-cap/KeyCap.tsx";

// Data display: layout, key-value rows, empty states, sorting.
export { Inset } from "./primitives/inset/Inset.tsx";
export { Row, type RowSize, type RowTone } from "./primitives/row/Row.tsx";
export { SectionTitle } from "./primitives/section-title/SectionTitle.tsx";
export { GridCell, type GridCellTone } from "./primitives/grid-cell/GridCell.tsx";
export {
  IconHero,
  type IconHeroSize,
  type IconHeroTone,
} from "./primitives/icon-hero/IconHero.tsx";
export { KeyedFadeIn } from "./primitives/keyed-fade-in/KeyedFadeIn.tsx";
export {
  CardButton,
  type CardButtonSize,
  type CardButtonTone,
} from "./primitives/card-button/CardButton.tsx";
export { ListEmpty } from "./primitives/list-empty/ListEmpty.tsx";
export { SortControl } from "./primitives/sort-control/SortControl.tsx";
export { SortHeader, type SortHeaderSize } from "./primitives/sort-header/SortHeader.tsx";
export type { SortDirection } from "./primitives/sort-control/sortDirection.ts";

// QR code.
export { QrCard, type QrCardSize } from "./primitives/qr-card/QrCard.tsx";

// patterns: composed primitives, still zero business logic.
export { Field, type FieldProps, type FieldSize } from "./patterns/field/Field.tsx";
export {
  TextareaField,
  type TextareaFieldProps,
} from "./patterns/textarea-field/TextareaField.tsx";
export {
  ActionMenu,
  type ActionMenuAction,
  type ActionMenuProps,
} from "./patterns/action-menu/ActionMenu.tsx";
export { Menu, type MenuOption, type MenuProps } from "./patterns/menu/Menu.tsx";
export {
  ContextMenu,
  type ContextMenuAction,
  type ContextMenuProps,
} from "./patterns/context-menu/ContextMenu.tsx";
export { PageTitle } from "./patterns/page-title/PageTitle.tsx";
export { TitleSwitcher } from "./patterns/title-switcher/TitleSwitcher.tsx";
export { ChoiceSheet, type ChoiceOption } from "./patterns/choice-sheet/ChoiceSheet.tsx";
export { InfoSheet, type InfoSheetProps } from "./patterns/info-sheet/InfoSheet.tsx";
export {
  SheetHeader,
  type SheetHeaderAction,
  type SheetHeaderIconAction,
} from "./patterns/sheet-header/SheetHeader.tsx";
export { BackButton } from "./patterns/back-button/BackButton.tsx";
export { BottomActionBar } from "./patterns/bottom-action-bar/BottomActionBar.tsx";
export { HoldButton } from "./patterns/hold-button/HoldButton.tsx";
export { Callout, type CalloutAction, type CalloutTone } from "./patterns/callout/Callout.tsx";
export { StatePanel } from "./patterns/state-panel/StatePanel.tsx";
export { ErrorCard } from "./patterns/error-card/ErrorCard.tsx";
export { DegradedNotice } from "./patterns/degraded-notice/DegradedNotice.tsx";
export { RetryRow, type RetryRowProps } from "./patterns/retry-row/RetryRow.tsx";
export { LoadingPanel } from "./patterns/loading-panel/LoadingPanel.tsx";
export { EmptyState, type EmptyStateAction } from "./patterns/empty-state/EmptyState.tsx";
export { SkeletonList, type SkeletonSlot } from "./patterns/skeleton-list/SkeletonList.tsx";
export { LoadMoreButton } from "./patterns/load-more-button/LoadMoreButton.tsx";
export { SettingsGroup } from "./patterns/settings-group/SettingsGroup.tsx";
export {
  SettingsRow,
  type SettingsRowMenu,
  type SettingsRowProps,
} from "./patterns/settings-row/SettingsRow.tsx";
export { SwipeTabs, type SwipeTabSpec } from "./patterns/swipe-tabs/SwipeTabs.tsx";
export { ActionCard } from "./patterns/action-card/ActionCard.tsx";
export { ListItem, useListItemInsets } from "./patterns/list-item/ListItem.tsx";
export { ListSectionHeader } from "./patterns/list-section-header/ListSectionHeader.tsx";
// Inbox summary card (decision 0036) and Android filter chips under the native top app bar (decision 0126).
export { SummaryCard, type SummaryCardProps } from "./patterns/summary-card/SummaryCard.tsx";
export {
  FilterChips,
  type FilterChipOption,
  type FilterChipsProps,
} from "./patterns/filter-chips/FilterChips.tsx";
// Home bottom tab bar: iOS / Android share system NativeTabs.
export { HomeTabBar } from "./patterns/home-tab-bar/HomeTabBar.tsx";
export { useHomeTabBottomInset, type HomeTabKey } from "./patterns/home-tab-bar/homeTabContext.ts";
export type { TabBarItem, TabBarProps } from "./patterns/home-tab-bar/tabBarProps.ts";

// Chat components: structural types only, no business context imports; card renderers are registered by the shell.
export { Bubble } from "./patterns/chat/Bubble.tsx";
export {
  CardSlot,
  ChatCardRegistryProvider,
  type ChatCardRegistry,
  type ChatCardRenderer,
} from "./patterns/chat/CardSlot.tsx";
export { ChatSurface } from "./patterns/chat/ChatSurface.tsx";
export { JumpToLatest } from "./patterns/chat-thread/ChatBottomCard.tsx";
export {
  ChatThread,
  waitingRequest,
  type ChatNumberKeys,
  type ChatThreadProps,
} from "./patterns/chat-thread/ChatThread.tsx";
export type { ChatDictation } from "./patterns/chat-thread/ChatBottom.tsx";
export type { ChatNext } from "./patterns/chat-thread/ChatNextStep.tsx";
export { AfterAnswer } from "./patterns/chat-thread/ChatNextStep.tsx";
export type { ChatPicture } from "./patterns/chat-thread/ChatPictures.tsx";
export type { ChatPictureDraft } from "./patterns/chat-thread/useChatCompose.ts";
export { ChatSettingsSheet } from "./patterns/chat-thread/ChatSettingsSheet.tsx";
export { sayNotSent } from "./patterns/chat-thread/sayNotSent.ts";
export { RequestCard, type RequestCardProps } from "./patterns/request-card/RequestCard.tsx";
export { useChatAnswer } from "./patterns/request-card/useChatAnswer.ts";
export { OperationApprovalCard } from "./patterns/request-card/OperationApprovalCard.tsx";
export { BotMessage } from "./patterns/bot-message/BotMessage.tsx";
export {
  BotDecisionCard,
  type BotDecisionCardProps,
} from "./patterns/bot-decision-card/BotDecisionCard.tsx";
export { BotReplyNote } from "./patterns/bot-reply/BotReplyNote.tsx";
export { LocalTaskRows } from "./patterns/local-task-rows/LocalTaskRows.tsx";
export {
  LendProposalCard,
  LendTaskCard,
  LentLine,
  type LendProposalCardProps,
  type LendTaskCardProps,
} from "./patterns/bot-lend-card/BotLendCard.tsx";
export { LendSheet, type LendSheetProps } from "./patterns/lend-sheet/LendSheet.tsx";
export type { DecisionCardPlace } from "./patterns/review-card/cardParts.tsx";
export {
  AgentRequestCard,
  type AgentRequestCardProps,
} from "./patterns/review-card/AgentRequestCard.tsx";
export { DelegatedAnswers } from "./patterns/review-card/DelegatedAnswers.tsx";
export {
  FailedQuestionCard,
  type FailedQuestionCardProps,
} from "./patterns/review-card/FailedQuestionCard.tsx";
export { LeftoverChangesCard } from "./patterns/review-card/LeftoverChangesCard.tsx";
export {
  ReviewCard,
  ReviewCardLoading,
  type ReviewCardProps,
} from "./patterns/review-card/ReviewCard.tsx";
export { ReviewChanges } from "./patterns/review-card/ReviewChanges.tsx";
export { DateDivider } from "./patterns/chat/DateDivider.tsx";
export { dateDividerLabel } from "./patterns/chat/dateDividerLabel.ts";
export { CHAT_MENU_ACTIONS, hasMenuActions } from "./patterns/chat/chatActions.ts";
export { TriggerPicker, type TriggerPickerOption } from "./patterns/chat/TriggerPicker.tsx";
export {
  MessageActions,
  firstEmojiOf,
  type ChatMessageActionLabels,
} from "./patterns/chat/MessageActions.tsx";
export {
  MessageRow,
  type MessageRowLabels,
  type MessageRowProps,
} from "./patterns/chat/MessageRow.tsx";
export { ReactionBar } from "./patterns/chat/ReactionBar.tsx";
export { ReplyPreview, ReplyQuote } from "./patterns/chat/ReplyPreview.tsx";
export { RichText } from "./patterns/chat/RichText.tsx";
export type {
  ChatAction,
  ChatAttachment,
  ChatAuthor,
  ChatAuthorKind,
  ChatContent,
  ChatMessageStatus,
  ChatMessageView,
  ChatReaction,
  ChatReplyRef,
  ChatTimeMark,
  Entity,
  RichBlock,
  RichInline,
} from "./patterns/chat/chatTypes.ts";
export {
  TerminalMessageBox,
  type TerminalAttachmentSource,
  type TerminalDictation,
} from "./patterns/terminal-message-box/TerminalMessageBox.tsx";
export {
  ChangeBones,
  ChangeCounts,
  ChangeHead,
  ChangeLines,
  ChangeText,
  type ChangeLine,
} from "./patterns/change-card/ChangeCard.tsx";
export { TerminalBones } from "./patterns/terminal-foot/TerminalBones.tsx";
export { TerminalChoices } from "./patterns/terminal-foot/TerminalChoices.tsx";
export { TerminalNote } from "./patterns/terminal-foot/TerminalNote.tsx";
export { TerminalArrowPad } from "./patterns/terminal-key-bar/TerminalArrowPad.tsx";
export { TerminalKeyBar } from "./patterns/terminal-key-bar/TerminalKeyBar.tsx";
export {
  DEFAULT_TERMINAL_MODES,
  decodeTerminalModes,
  type TerminalModes,
} from "./patterns/terminal-key-bar/terminalModes.ts";
export {
  encodeTerminalArrow,
  encodeTerminalKey,
  nextModifiers,
  NO_TERMINAL_MODIFIERS,
  TERMINAL_ENTER_KEY,
  TERMINAL_KEY_PAGES,
  type TerminalArrowDirection,
  type TerminalKeyDefinition,
  type TerminalKeyPage,
  type TerminalModifier,
  type TerminalModifiers,
} from "./patterns/terminal-key-bar/terminalKeys.ts";

// infra: foundations and gates (native sheet, pager, platform fallbacks, destructive confirmation).
export { Sheet, type SheetProps, type SheetSize, type SheetSurface } from "./infra/sheet/Sheet.tsx";
export { PopoverSheet } from "./infra/sheet/PopoverSheet.tsx";
export { useSheet, useSheetWith, type SubjectSheet } from "./infra/sheet/useSheet.ts";
export { useSheetBodyAlive } from "./infra/sheet/useSheetBodyAlive.ts";
export type { SheetController, SheetOutcome } from "./infra/sheet/sheetSession.ts";
export { SheetScrollView, type SheetScrollViewProps } from "./infra/sheet/SheetScrollView.tsx";
export { useExpandSheet } from "./infra/sheet/useExpandSheet.ts";
export { SheetFooter } from "./infra/sheet/SheetFooter.tsx";
export { SheetFlashList, type SheetFlashListProps } from "./infra/sheet/SheetFlashList.tsx";
export { useIsSheetOpen, useIsSheetOccludingScreen } from "./infra/sheet-presence/sheetPresence.ts";
export { sheetBodyListMaxHeight } from "./infra/sheet/nativeSheetMetrics.ts";
export { FormScrollView } from "./infra/form-scroll-view/FormScrollView.tsx";
export {
  KEYBOARD_BOTTOM_OFFSET,
  type FormScrollViewProps,
  type FormScrollViewRef,
} from "./infra/form-scroll-view/formScrollViewProps.ts";
export {
  useConfirmDestructive,
  type ConfirmDestructiveRequest,
} from "./infra/confirm-destructive/useConfirmDestructive.ts";
export { ContentScrollAnchor } from "./infra/content-scroll-anchor/ContentScrollAnchor.tsx";
export { SideMenu, type SideMenuMethods } from "./infra/side-menu/SideMenu.tsx";
export { Screen, type ScreenSurface } from "./infra/screen/Screen.tsx";

// Infrastructure: virtualized list, swipe pager, swipe actions, pull-to-refresh, clipboard.
export {
  FlashList,
  type FlashListRef,
  type ListRenderItemInfo,
} from "./infra/flash-list/FlashList.ts";
export { SwipePager } from "./infra/swipe-pager/SwipePager.tsx";
export {
  useSwipeTabsPager,
  type SwipeTabsPagerBinding,
} from "./infra/swipe-pager/useSwipeTabsPager.ts";
export {
  isPageMounted,
  pageHeightAtPosition,
  pagerBoxHeight,
} from "./infra/swipe-pager/tabPagerMath.ts";
export { SwipeActions, type SwipeAction } from "./infra/swipe-actions/SwipeActions.tsx";
export { PullRefreshControl } from "./infra/pull-refresh-control/PullRefreshControl.tsx";
export { useCopy, type CopyApi } from "./infra/use-copy/useCopy.ts";
