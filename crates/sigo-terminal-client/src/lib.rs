//! Layer 3 desktop client for Sigo terminal streams, VT feeding, native input encoding,
//! scrollback, selection, search, hyperlinks, mouse reporting, Kitty graphics, and file upload
//! (ADR-0087, SIGO-1049, SIGO-1068).

mod control;
mod desktop_presence;
mod file_drop;
mod interactions;
mod link_pointer;
mod links;
mod mouse;
mod numeric;
mod pane;
mod paste;
mod presence;
mod recovery;
mod resume;
mod scroll_target;
mod scrollback;
mod search;
mod selection;
mod session;
mod tasks;
mod types;
mod wheel;

pub use control::PaneControlSnapshot;
pub use desktop_presence::{
    AwayTracker, PRESENCE_POLL, PresenceInput, PresenceSample, PresenceSources, ScreenLockEvent,
};
pub use file_drop::{
    FileDropPlan, is_macos_temp_screenshot, plan_file_drop, shell_escape_posix_path,
};
pub use interactions::{
    ClipboardPayload, DropOutcome, FilePeekState, InteractionError, LinkActivationOutcome,
    PasteOutcome, PersistedTerminalSettings, SecureInputSnapshot, SecureInputState,
    TerminalInteractionController, TerminalInteractionPort, format_option_as_alt,
    parse_option_as_alt,
};
pub use link_pointer::{LinkHover, LinkPointer, opens_links};
pub use links::{DetectedLink, LinkTarget, file_uri_to_path, is_allowed_link_url};
pub use mouse::{MouseController, MouseRouteOutcome};
pub use pane::{GridPoint, MAX_PENDING_TEXT_BYTES, PendingTextSubmission, TerminalPane};
pub use paste::{CtrlVDecision, detect_image_type};
pub use presence::{SessionPresenceTracker, map_control_holders};
pub use resume::{PaneResumeState, ResumeDisposition};
pub use scroll_target::TerminalScrollTarget;
pub use scrollback::{HistoryBoundary, ScrollbackSnapshot};
pub use search::{TerminalSearchSnapshot, ViewportMatchSpan};
pub use selection::{AbsCellPos, SelectionMode, ViewportSelectionSpan};
pub use session::TerminalSession;
pub use sigo_environment_client::TerminalStreamPriority;
pub use sigo_records::records::{
    FileUploadStatus, PasteResult, TerminalImageType, TerminalResumeCursor,
};
pub use sigo_terminal_input::{KeyRoute, LineEdit, TextRoute, route_key, route_text};
pub use sigo_terminal_machine::{
    ControlPhase, DefaultColors, GridSize, HANDOFF_DWELL_MS, HANDOFF_IDLE_MS, HANDOFF_TTL_MS,
    HandoffAction, HandoffEntry, HandoffEvent, HandoffMachine, HandoffPhase, HandoffTarget,
    ObservingBanner, TakeOutcome, ViewerPresence,
};
pub use sigo_vt::{
    CursorStyle, KeyAction, KeyInput, KeyMods, MouseAction, MouseButton, MouseFormat, MouseInput,
    MouseModes, MouseTracking, OptionAsAlt, RenderState, ScrollbackConfig, keys,
};
pub use types::{
    AboveViewportRow, DEFAULT_FONT_FAMILY, DEFAULT_FONT_SIZE_PX, KeyboardAccessMode,
    MAX_FONT_SIZE_PX, MIN_FONT_SIZE_PX, PaneAccessibilitySnapshot, PaneFrameExtras, PaneGridText,
    TerminalAddress, TerminalClientError, TerminalFontSettings, TerminalPaneConfig,
    TerminalViewModel, UploadReceipt, WakeSink,
};
pub use wheel::{
    CellPoints, LINES_PER_WHEEL_NOTCH, WheelContext, WheelDelta, WheelInput, WheelMotion,
    WheelPhase, WheelPointer, WheelRoute,
};
