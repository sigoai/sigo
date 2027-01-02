//! Open files: the one in `FilePeek` and those of the file panes.
//!
//! Both kinds are found, read, kept live and shown the same way. A view is loaded once and then
//! re-read by its live root whenever the file may have changed.

use sigo_environment_client::{
    CallError, ChannelError, ErrorKind, FilesFileKindInfo, FilesReadDiffResult,
    FilesReadFileResult, FilesReadPurpose, FilesRootInfo, FilesRootKindInfo, FilesTarget,
    FilesTerminalResolveModeInfo, FilesTerminalSource, FilesTerminalTarget,
    ResolveTerminalPathInfo,
};
use sigo_terminal_client::file_uri_to_path;

use super::live::LiveRootId;
use super::written_lines::WrittenLines;
use super::{
    Arc, Backoff, CancellationToken, EnvironmentClientError, FileFreshness, FilePeekSlice,
    FilesConnection, FilesProjection, FilesState, READ_MAX_BYTES, RailPhase, ShellFilesPort,
    SliceReceiver, SliceSlot, build_direct_chat_patch_peek, build_failed_file_slice,
    build_loading_file_slice, codes, files_error_message, is_missing, is_retryable, is_transient,
};

/// Identifies one open file. A file opened again has a new id, so a late read of the previous one
/// finds nothing to replace.
pub type FileViewId = u64;

/// Names the file to open and the computer that owns it.
#[derive(Debug, Clone)]
pub enum FileRequest {
    /// Entry point #1: a path under the root the Files rail shows.
    Rail {
        target: FilesTarget,
        root: FilesRootInfo,
        path: String,
    },
    /// Entry point #2: a terminal link, resolved against the terminal's own directory.
    Terminal {
        source: FilesTerminalSource,
        link: FilesTerminalTarget,
    },
    /// Entry point #3: a file of a Chat card, which may carry its own patch.
    Chat {
        target: FilesTarget,
        path: String,
        diff_patch: Option<String>,
    },
    /// Entry point #4: the absolute path of a file pane.
    Absolute { target: FilesTarget, path: String },
}

impl FileRequest {
    const fn target(&self) -> &FilesTarget {
        match self {
            Self::Rail { target, .. }
            | Self::Chat { target, .. }
            | Self::Absolute { target, .. } => target,
            Self::Terminal { source, .. } => source.target(),
        }
    }
}

pub(super) struct OpenFile {
    request: Option<FileRequest>,
    /// View mode of the first content; afterwards the user's choice stays.
    first_mode: Option<String>,
    is_git_repo: bool,
    pub(super) slice: FilePeekSlice,
    slot: Arc<SliceSlot<FilePeekSlice>>,
    /// The bytes behind `slice.image_id`, kept out of the slice that every update compares.
    image: Option<Vec<u8>>,
    written: WrittenLines,
    /// Ends the load of the file, not the subscription of its root.
    load: CancellationToken,
    pub(super) live: Option<LiveRootId>,
    /// The file may have changed since it was last read.
    pub(super) stale: bool,
    /// Orders reads by when they started; an older one never replaces a newer one.
    shown_ticket: u64,
}

impl OpenFile {
    pub(super) fn publish(&self) {
        let _ = self.slot.publish(self.slice.clone());
    }

    /// Names the agent that writes the file now, or `None` once its mark expired.
    pub(super) fn set_live_agent(&mut self, agent: Option<String>) {
        if agent.is_none() {
            self.forget_written_lines();
        } else if self.slice.live_agent.is_none() && self.slice.kind == "text" {
            self.slice.written_lines = self.written.started(&self.slice.content);
        }
        self.slice.live_agent = agent;
    }

    fn forget_written_lines(&mut self) {
        self.written = WrittenLines::default();
        self.slice.written_lines.clear();
    }

    fn mark_deleted(&mut self) {
        self.slice.freshness = FileFreshness::Deleted;
        self.slice.can_pin_as_pane = false;
        self.forget_written_lines();
    }

    /// Shows that the file could not be found and returns whether to try again. Content that was
    /// read stays: a Host that just restarted can refuse a file it will serve a moment later.
    fn show_load_failure(&mut self, err: &EnvironmentClientError) -> bool {
        let mut retry = true;
        if self.slice.has_content() {
            if is_missing(err) {
                self.mark_deleted();
            } else {
                self.slice.freshness = FileFreshness::Offline;
            }
        } else if let Some(FileRequest::Chat {
            path,
            diff_patch: Some(patch),
            ..
        }) = &self.request
        {
            self.slice = FilePeekSlice {
                environment_id: self.slice.environment_id.clone(),
                core_id: self.slice.core_id.clone(),
                ..build_direct_chat_patch_peek(path, patch, self.slice.is_local)
            };
            retry = false;
        } else {
            self.fail(err);
            retry = is_retryable(err);
        }
        self.publish();
        retry
    }

    fn show_read_failure(&mut self, err: &EnvironmentClientError) {
        if self.slice.has_content() && is_missing(err) {
            self.mark_deleted();
        } else if !self.slice.has_content() || !is_transient(err) {
            self.fail(err);
        } else if is_retryable(err) {
            self.slice.freshness = FileFreshness::Offline;
        }
        self.publish();
    }

    fn fail(&mut self, err: &EnvironmentClientError) {
        self.slice = std::mem::take(&mut self.slice).failed(files_error_message(err));
        self.image = None;
        self.written = WrittenLines::default();
    }
}

/// What a read needs, taken from the view when the read starts.
struct ReadPlan {
    ticket: u64,
    root_handle: String,
    path: String,
    with_diff: bool,
}

impl FilesState {
    /// The root of the rail. A restored one has no handle until the computer opens it again, so
    /// nothing can be read from it.
    fn opened_root(&self) -> Option<FilesRootInfo> {
        self.root.clone().filter(|root| !root.handle.is_empty())
    }

    /// Whether the rail or an open file shows that the computer of `target` is offline.
    fn is_away(&self, target: &FilesTarget) -> bool {
        let rail = self.phase == RailPhase::Offline && self.target.as_ref() == Some(target);
        rail || self.files.values().any(|file| {
            file.slice.freshness == FileFreshness::Offline
                && file.request.as_ref().map(FileRequest::target) == Some(target)
        })
    }
}

impl FilesProjection {
    /// Opens `FilePeek` for a path inside the root of the rail.
    pub fn open_file_peek(self: &Arc<Self>, path: &str, mode: Option<&str>) {
        let path = path.to_owned();
        let mode = mode.map(str::to_owned);
        self.transition(move |this, guard| {
            let mut slice = build_loading_file_slice("rail", &path, guard.is_local);
            let Some((target, root)) = guard.target.clone().zip(guard.opened_root()) else {
                let failed = build_failed_file_slice(
                    "rail",
                    &path,
                    &EnvironmentClientError::Channel(ChannelError::NotConnected),
                );
                this.replace_peek(guard, None, failed, None);
                return;
            };
            guard.selected_path = Some(path.clone());
            this.publish_rail(guard);
            slice.enter_root(&root, &path, guard.is_local);
            mode.as_deref()
                .unwrap_or("file")
                .clone_into(&mut slice.view_mode);
            let request = FileRequest::Rail { target, root, path };
            this.replace_peek(guard, Some(request), slice, mode.as_deref());
        });
    }

    /// Reads the diff of one file under the root of the rail, as a unified patch for the Changes
    /// sheet. It is empty when the file has no lines to show: binary, or over the size limit.
    pub async fn read_change(
        self: &Arc<Self>,
        path: &str,
    ) -> Result<String, EnvironmentClientError> {
        let (connection, root_handle) = self.rail_connection().await?;
        let operation = self.next_operation_id("read-change")?;
        let diff = connection
            .port
            .read_diff(&root_handle, path, &operation)
            .await?;
        Ok(diff.to_unified_patch())
    }

    /// Opens `FilePeek` for a terminal `Cmd+click` link.
    pub fn open_file_from_terminal_link(
        self: &Arc<Self>,
        source: FilesTerminalSource,
        link: FilesTerminalTarget,
        origin_label: Option<&str>,
        line: Option<u32>,
        column: Option<u32>,
    ) {
        let path = file_uri_to_path(&link.value).unwrap_or_else(|| link.value.clone());
        let slice = FilePeekSlice {
            origin_label: origin_label.map(ToOwned::to_owned),
            highlight_line: line,
            highlight_column: column,
            ..build_loading_file_slice("terminal", &path, false)
        };
        let request = FileRequest::Terminal { source, link };
        self.transition(move |this, guard| {
            this.replace_peek(guard, Some(request), slice, Some("file"));
        });
    }

    /// Opens `FilePeek` from a `ChatThread` turn-change card. When the file cannot be opened it
    /// shows the card's own patch, else the failure.
    pub fn open_file_from_chat(
        self: &Arc<Self>,
        target: FilesTarget,
        path: &str,
        diff_patch: Option<&str>,
    ) {
        let slice = FilePeekSlice {
            origin_label: Some(String::from("Opened from Chat")),
            ..build_loading_file_slice("chat", path, false)
        };
        let mode = if diff_patch.is_some() { "diff" } else { "file" };
        let request = FileRequest::Chat {
            target,
            path: path.to_owned(),
            diff_patch: diff_patch.map(ToOwned::to_owned),
        };
        self.transition(move |this, guard| {
            this.replace_peek(guard, Some(request), slice, Some(mode));
        });
    }

    /// Opens `FilePeek` for a file that another file links to by its absolute path. Returns `false`
    /// and keeps what is open while the computer is away: it cannot read the file.
    #[must_use]
    pub fn open_linked_file(self: &Arc<Self>, target: FilesTarget, path: &str) -> bool {
        let path = path.to_owned();
        self.transition(move |this, guard| {
            if guard.is_away(&target) {
                return false;
            }
            let slice = build_loading_file_slice("link", &path, false);
            let request = FileRequest::Absolute { target, path };
            this.replace_peek(guard, Some(request), slice, None);
            true
        })
    }

    /// The bytes of an image that an open file shows, by the `image_id` of its slice.
    #[must_use]
    pub fn file_image(self: &Arc<Self>, image_id: u64) -> Option<Vec<u8>> {
        self.transition(move |_, guard| {
            let mut files = guard.files.values();
            files
                .find(|file| file.slice.image_id == Some(image_id))?
                .image
                .clone()
        })
    }

    /// Shows a peek that needs no read, such as a Chat patch without a computer to ask.
    pub fn apply_direct_file_peek(self: &Arc<Self>, slice: FilePeekSlice) {
        self.transition(move |this, guard| this.replace_peek(guard, None, slice, None));
    }

    /// Loads the file of the current peek again after an error.
    pub fn retry_file_peek(self: &Arc<Self>) {
        self.transition(move |this, guard| {
            let Some(id) = guard.peek else { return };
            if let Some(file) = guard.files.get_mut(&id)
                && let Some(request) = &file.request
            {
                let source = file.slice.source.clone();
                let path = file.slice.path.clone();
                file.slice = FilePeekSlice {
                    environment_id: Some(request.target().environment_id().clone()),
                    core_id: Some(request.target().core_id().clone()),
                    origin_label: file.slice.origin_label.clone(),
                    highlight_line: file.slice.highlight_line,
                    highlight_column: file.slice.highlight_column,
                    ..build_loading_file_slice(&source, &path, file.slice.is_local)
                };
                file.publish();
                this.start_load(guard, id);
            }
        });
    }

    /// Switches `FilePeek` view mode between `"file"`, `"diff"`, and `"preview"`.
    pub fn set_peek_view_mode(self: &Arc<Self>, mode: &str) {
        let normalized = match mode {
            "diff" => "diff",
            "preview" => "preview",
            _ => "file",
        };

        self.transition(move |_, guard| {
            let Some(id) = guard.peek else { return };
            if let Some(file) = guard.files.get_mut(&id) {
                normalized.clone_into(&mut file.slice.view_mode);
                file.publish();
            }
        });
    }

    pub fn close_file_peek(self: &Arc<Self>) {
        self.transition(move |this, guard| {
            if let Some(id) = guard.peek.take() {
                close_view(guard, id);
            }
            let _ = this.peek_slot.publish(FilePeekSlice::default());
        });
    }

    /// Opens a file pane. Its file stays live until [`Self::close_file_pane`].
    pub fn open_file_pane(self: &Arc<Self>, target: FilesTarget, path: &str) -> FileViewId {
        let request = FileRequest::Absolute {
            target,
            path: path.to_owned(),
        };
        self.open_pane(Some(request), build_loading_file_slice("pane", path, false))
    }

    /// Opens a file pane whose computer cannot be named, to show why.
    pub fn open_failed_file_pane(
        self: &Arc<Self>,
        path: &str,
        err: &EnvironmentClientError,
    ) -> FileViewId {
        self.open_pane(None, build_failed_file_slice("pane", path, err))
    }

    fn open_pane(
        self: &Arc<Self>,
        request: Option<FileRequest>,
        slice: FilePeekSlice,
    ) -> FileViewId {
        let slot = Arc::new(SliceSlot::new(slice.clone()));
        self.transition(move |this, guard| {
            this.open_view(guard, request, slice, slot, Some("file"))
        })
    }

    /// The slices of an open file pane.
    #[must_use]
    pub fn subscribe_file_pane(
        self: &Arc<Self>,
        id: FileViewId,
    ) -> Option<SliceReceiver<FilePeekSlice>> {
        self.transition(move |_, guard| guard.files.get(&id).map(|file| file.slot.subscribe()))
    }

    pub fn close_file_pane(self: &Arc<Self>, id: FileViewId) {
        self.transition(move |_, guard| {
            if guard.peek != Some(id) {
                close_view(guard, id);
            }
        });
    }

    fn replace_peek(
        self: &Arc<Self>,
        state: &mut FilesState,
        request: Option<FileRequest>,
        slice: FilePeekSlice,
        mode: Option<&str>,
    ) {
        let previous = state.peek.take();
        let slot = Arc::clone(&self.peek_slot);
        state.peek = Some(self.open_view(state, request, slice, slot, mode));
        if let Some(previous) = previous {
            close_view(state, previous);
        }
    }

    fn open_view(
        self: &Arc<Self>,
        state: &mut FilesState,
        request: Option<FileRequest>,
        mut slice: FilePeekSlice,
        slot: Arc<SliceSlot<FilePeekSlice>>,
        mode: Option<&str>,
    ) -> FileViewId {
        if let Some(request) = &request {
            let target = request.target();
            slice.environment_id = Some(target.environment_id().clone());
            slice.core_id = Some(target.core_id().clone());
        }
        let id = self.next_id();
        let file = OpenFile {
            request,
            first_mode: mode.map(ToOwned::to_owned),
            is_git_repo: false,
            slice,
            slot,
            image: None,
            written: WrittenLines::default(),
            load: CancellationToken::new(),
            live: None,
            stale: false,
            shown_ticket: 0,
        };
        file.publish();
        state.files.insert(id, file);
        self.start_load(state, id);
        id
    }

    /// Finds and reads the file in the background, in place of any earlier load.
    fn start_load(self: &Arc<Self>, state: &mut FilesState, id: FileViewId) {
        let Some(file) = state.files.get_mut(&id) else {
            return;
        };
        let Some(request) = file.request.clone() else {
            return;
        };
        file.load.cancel();
        file.load = self.shutdown.child_token();
        let load = file.load.clone();
        self.connector
            .spawn(Box::pin(Arc::clone(self).load_view(id, request, load)));
    }

    /// Opens the file of a lost root again by its absolute path.
    pub(super) fn relocate_view(self: &Arc<Self>, state: &mut FilesState, id: FileViewId) {
        let Some(file) = state.files.get_mut(&id) else {
            return;
        };
        file.live = None;
        file.request = file.request.take().map(|request| FileRequest::Absolute {
            target: request.target().clone(),
            path: file.slice.resolved_path.clone(),
        });
        self.start_load(state, id);
    }

    async fn load_view(
        self: Arc<Self>,
        id: FileViewId,
        request: FileRequest,
        cancel: CancellationToken,
    ) {
        let load = async {
            let mut backoff = Backoff::new();
            while let Err(err) = self.try_load_view(id, &request, &cancel).await {
                let current = cancel.clone();
                let retry = self.transition(move |_, guard| {
                    if current.is_cancelled() {
                        return false;
                    }
                    let Some(file) = guard.files.get_mut(&id) else {
                        return false;
                    };
                    file.show_load_failure(&err)
                });
                if !retry {
                    return;
                }
                backoff.pause().await;
            }
        };
        tokio::select! {
            biased;
            () = cancel.cancelled() => {}
            () = load => {}
        }
    }

    /// Joins the live root of the file and reads it. Once joined, the root owns every re-read.
    async fn try_load_view(
        self: &Arc<Self>,
        id: FileViewId,
        request: &FileRequest,
        cancel: &CancellationToken,
    ) -> Result<(), EnvironmentClientError> {
        let connection = self.connector.connect(request.target()).await?;
        let (root, path) = self.locate(&connection, request).await?;

        let current = cancel.clone();
        let request = request.clone();
        let local = connection.is_local;
        let joined = self.transition(move |this, guard| {
            if current.is_cancelled() || !guard.files.contains_key(&id) {
                return false;
            }
            let live = this.live_root(guard, request.target(), &root.handle);
            let agent = guard
                .roots
                .get(&live)
                .and_then(|root| root.live_agents.get(&path).cloned());
            let mut previous = None;
            if let Some(file) = guard.files.get_mut(&id) {
                previous = file.live.replace(live).filter(|previous| *previous != live);
                file.is_git_repo = root.kind == FilesRootKindInfo::Git;
                file.slice.enter_root(&root, &path, local);
                if let FileRequest::Absolute { path, .. } = &request {
                    path.clone_into(&mut file.slice.resolved_path);
                }
                file.set_live_agent(agent);
                file.publish();
            }
            if let Some(previous) = previous {
                guard.release_root(previous);
            }
            true
        });
        if !joined {
            return Ok(());
        }
        if !self.read_view(id, connection.port.as_ref()).await {
            self.transition(move |_, guard| {
                if let Some(live) = guard.files.get(&id).and_then(|file| file.live) {
                    guard.wake_root(live);
                }
            });
        }
        Ok(())
    }

    pub(super) async fn locate(
        &self,
        connection: &FilesConnection,
        request: &FileRequest,
    ) -> Result<(FilesRootInfo, String), EnvironmentClientError> {
        let port = connection.port.as_ref();
        match request {
            FileRequest::Rail { root, path, .. } => Ok((root.clone(), path.clone())),
            FileRequest::Terminal { source, link } => {
                let op_id = self.next_operation_id("resolve-terminal-path")?;
                let mode = FilesTerminalResolveModeInfo::Open;
                match port
                    .resolve_terminal_path(source, link, mode, &op_id)
                    .await?
                {
                    ResolveTerminalPathInfo {
                        found: true,
                        root: Some(root),
                        relative_path,
                        ..
                    } => Ok((root, relative_path)),
                    _ => Err(EnvironmentClientError::Call(CallError::domain(
                        ErrorKind::NotFound,
                        codes::NOT_FOUND.to_owned(),
                        String::new(),
                    ))),
                }
            }
            FileRequest::Chat { target, path, .. } | FileRequest::Absolute { target, path } => {
                let op_id = self.next_operation_id("open-root-file")?;
                let opened = port.open_root_for_file(target, path, &op_id).await?;
                Ok((opened.root, opened.relative_path))
            }
        }
    }

    /// Reads the file and its diff and shows them. Returns `false` when the computer did not
    /// answer: the view is stale again and the root has to repeat the read.
    pub(super) async fn read_view(
        self: &Arc<Self>,
        id: FileViewId,
        port: &dyn ShellFilesPort,
    ) -> bool {
        let Some(plan) = self.transition(move |this, guard| {
            let file = guard.files.get(&id)?;
            Some(ReadPlan {
                ticket: this.next_id(),
                root_handle: file.slice.root_handle.clone(),
                path: file.slice.path.clone(),
                with_diff: file.is_git_repo || file.first_mode.as_deref() == Some("diff"),
            })
        }) else {
            return true;
        };
        let read = async {
            let read_op = self.next_operation_id("read-file")?;
            port.read_file(
                &plan.root_handle,
                &plan.path,
                Some(READ_MAX_BYTES),
                FilesReadPurpose::Open,
                &read_op,
            )
            .await
        }
        .await;
        let diff = if plan.with_diff {
            let result = async {
                let diff_op = self.next_operation_id("read-diff")?;
                port.read_diff(&plan.root_handle, &plan.path, &diff_op)
                    .await
            }
            .await;
            match result {
                Ok(diff) => DiffRead::Shown(diff),
                Err(err) if is_transient(&err) => DiffRead::Unanswered,
                Err(_) => DiffRead::Nothing,
            }
        } else {
            DiffRead::Nothing
        };

        self.transition(move |_, guard| {
            let Some(file) = guard.files.get_mut(&id) else {
                return true;
            };
            if file.shown_ticket > plan.ticket || file.slice.root_handle != plan.root_handle {
                return true;
            }
            file.shown_ticket = plan.ticket;
            let answered = !read.as_ref().is_err_and(is_transient) && diff != DiffRead::Unanswered;
            file.stale |= !answered;
            file.show_read(plan.ticket, read, diff);
            answered
        })
    }
}

/// What a read of the diff said.
#[derive(PartialEq)]
enum DiffRead {
    Shown(FilesReadDiffResult),
    /// There is no diff to show, or none was asked for.
    Nothing,
    Unanswered,
}

impl OpenFile {
    fn show_read(
        &mut self,
        ticket: u64,
        read: Result<FilesReadFileResult, EnvironmentClientError>,
        diff: DiffRead,
    ) {
        let had_content = self.slice.has_content();
        // The last diff stays when Host did not answer: "no changes" would be wrong.
        if (read.is_ok() && diff != DiffRead::Unanswered) || !had_content {
            let (patch, added, removed) = match diff {
                DiffRead::Shown(diff) => {
                    (diff.to_unified_patch(), diff.meta.added, diff.meta.removed)
                }
                DiffRead::Unanswered | DiffRead::Nothing => Default::default(),
            };
            self.slice.diff_patch = patch;
            self.slice.has_diff = !self.slice.diff_patch.is_empty() || added > 0 || removed > 0;
            (self.slice.added, self.slice.removed) = (added, removed);
        }
        let file = match read {
            Ok(file) => file,
            Err(err) => {
                if !had_content {
                    let mode = if self.slice.has_diff { "diff" } else { "file" };
                    mode.clone_into(&mut self.slice.view_mode);
                }
                self.show_read_failure(&err);
                return;
            }
        };
        if !had_content {
            let mode = match self.first_mode.as_deref() {
                Some("diff") if self.slice.has_diff => "diff",
                // A line can only be shown in the source.
                _ if self.slice.is_markdown && self.slice.highlight_line.is_none() => "preview",
                _ => "file",
            };
            mode.clone_into(&mut self.slice.view_mode);
        } else if self.slice.view_mode == "diff" && !self.slice.has_diff {
            "file".clone_into(&mut self.slice.view_mode);
        }
        let kind = match file.meta.kind {
            FilesFileKindInfo::Image => "image",
            FilesFileKindInfo::Binary => "binary",
            FilesFileKindInfo::Text => "text",
        };
        let mut content = String::new();
        let mut image = None;
        match file.meta.kind {
            FilesFileKindInfo::Text => {
                content = String::from_utf8_lossy(&file.bytes).into_owned();
            }
            FilesFileKindInfo::Image => image = Some(file.bytes),
            FilesFileKindInfo::Binary => {}
        }
        if self.image != image {
            self.slice.image_id = image.is_some().then_some(ticket);
            self.image = image;
        }
        if kind != "text" || self.slice.kind != "text" {
            self.forget_written_lines();
        } else if self.slice.content != content {
            let previous = std::mem::take(&mut self.slice.content);
            let writing = self.slice.live_agent.is_some();
            self.slice.written_lines = self.written.changed(previous, &content, writing);
        }
        let line_count = file
            .meta
            .line_count
            .unwrap_or_else(|| content.lines().count() as u64);
        let slice = std::mem::take(&mut self.slice);
        self.slice = FilePeekSlice {
            kind: kind.to_owned(),
            freshness: FileFreshness::Live,
            mime: file.meta.mime,
            content,
            line_count,
            total_line_count: file.meta.total_line_count.unwrap_or(line_count),
            truncated: file.meta.truncated || file.partial,
            size_bytes: file.meta.size,
            can_pin_as_pane: slice.source != "pane" && kind != "binary",
            error: None,
            ..slice
        };
        self.publish();
    }
}

fn close_view(state: &mut FilesState, id: FileViewId) {
    let Some(file) = state.files.remove(&id) else {
        return;
    };
    file.load.cancel();
    if let Some(live) = file.live {
        state.release_root(live);
    }
}
