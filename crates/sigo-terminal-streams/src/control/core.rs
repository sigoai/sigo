//! Sans-IO terminal control state machine (ADR-0082 section 4, ADR-0085 section 2, ADR-0095).
//!
//! Owns viewers, the epoch, the single control lease together with its writer, pending takes, and
//! Control grace deadlines. Callers pass time in as [`Instant`] values and lease I/O as a
//! [`LeaseIo`] implementation, so the state machine itself never awaits and never reads a clock.

use std::collections::{HashMap, HashSet};
use std::time::Instant;

use herdr_client::types::Display as CoreDisplay;
use sigo_records::records::{
    ControlHolder, ControlOwner, DownstreamRecord, InputRejection, MAX_RECORD_VIEWERS, TakeResult,
    TerminalGrid,
};

use super::paste::{self, PasteTracker};
use super::{CONTROL_GRACE, Client, Departure, HandedOverControl, LastControl, PtyInstance};
use crate::util::has_display;

/// The live input path behind a control lease: a core control channel's writer.
pub(crate) trait LeaseIo {
    /// Writes input bytes; `false` when the core channel is gone.
    fn input(&self, data: &[u8], automatic: bool) -> bool;
    /// Resizes the PTY; `false` when the core channel is gone.
    fn resize(&self, grid: TerminalGrid) -> bool;
    /// Merges display facts (cell size, colors, cursor) and reports them to core.
    fn apply_display(&mut self, display: &CoreDisplay);
    /// Closes the core control channel.
    fn close(self);
}

/// Identifies one mount in a control group. Later mounts have higher ids.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(crate) struct ViewerId(pub(crate) u64);

/// Identifies one take waiting for its core attach.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) struct TakeToken(u64);

/// One mounted viewer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Viewer {
    pub(crate) id: ViewerId,
    pub(crate) client: Client,
    pub(crate) holder: ControlHolder,
    /// The client's session it mounted in, whatever records stream of it; a later one has a higher
    /// number.
    pub(crate) connection: u64,
    pub(crate) visible: bool,
}

/// A control take as the records channel received it.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct TakeRequest {
    pub(crate) viewer: ViewerId,
    /// The viewer's measured grid.
    pub(crate) grid: TerminalGrid,
    /// A returning holder's take: granted only while nobody else took control since it held the
    /// same program, and never resizes a PTY its lease still holds.
    pub(crate) resume: bool,
    /// The program currently running in the terminal.
    pub(crate) pty: Option<PtyInstance>,
    pub(crate) display: CoreDisplay,
}

/// Which viewers must receive a fresh `control` record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Broadcast {
    pub(crate) exclude: Option<ViewerId>,
    /// Pending file landings must stop because control moved.
    pub(crate) cancel_uploads: bool,
}

/// Result of starting a take.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TakeStep {
    Done(TakeOutcome),
    /// Attach a core control channel at `grid`, then call [`ControlCore::finish_take`].
    Attach {
        token: TakeToken,
        grid: TerminalGrid,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct TakeOutcome {
    /// `Taken` is provisional until [`ControlCore::settle_take`] sees the PTY's actual grid.
    pub(crate) result: TakeResult,
    pub(crate) broadcast: Option<Broadcast>,
    /// A core attach reached the PTY without becoming the lease, so the PTY may have left the
    /// holder's grid.
    pub(crate) disturbed: bool,
}

impl TakeOutcome {
    const fn quiet(result: TakeResult) -> Self {
        Self {
            result,
            broadcast: None,
            disturbed: false,
        }
    }

    const fn disturbing(self) -> Self {
        Self {
            disturbed: true,
            ..self
        }
    }
}

/// Whether both name one known program. Core may not report the program; that proves nothing.
fn same_program(held: Option<PtyInstance>, now: Option<PtyInstance>) -> bool {
    held.is_some() && held == now
}

/// A lease's input path, and whether the program is inside a paste that came through it.
struct Writer<Io> {
    io: Io,
    paste: PasteTracker,
}

impl<Io: LeaseIo> Writer<Io> {
    fn input(&mut self, data: &[u8], automatic: bool) -> bool {
        if automatic {
            return self.io.input(data, true);
        }
        if self.paste.is_needless_end(data) {
            return true;
        }
        let written = self.io.input(data, false);
        if written {
            self.paste.written(data);
        }
        written
    }

    /// Closes the writer at the end of its lease. Returns whether it had to end a paste first.
    fn end(self) -> bool {
        let open = self.paste.is_open();
        if open {
            self.io.input(paste::END, false);
        }
        self.io.close();
        open
    }
}

enum Lease<Io> {
    /// A connected viewer holds control. `suspended` is a hidden mount's or a background
    /// pre-size lease: it keeps the PTY size but accepts no input.
    Held {
        viewer: ViewerId,
        client: Client,
        holder: ControlHolder,
        suspended: bool,
        pty: Option<PtyInstance>,
        writer: Writer<Io>,
    },
    /// The holder's channel dropped; its writer and PTY size wait for it until `deadline`.
    Graced {
        client: Client,
        holder: ControlHolder,
        pty: Option<PtyInstance>,
        deadline: Instant,
        writer: Writer<Io>,
    },
    /// Control held before a Host daemon restart; the holder reattaches at its own grid.
    Reclaimable {
        client: Client,
        holder: ControlHolder,
        pty: Option<PtyInstance>,
        deadline: Instant,
    },
}

impl<Io> Lease<Io> {
    fn client(&self) -> &Client {
        match self {
            Self::Held { client, .. }
            | Self::Graced { client, .. }
            | Self::Reclaimable { client, .. } => client,
        }
    }

    fn holder(&self) -> &ControlHolder {
        match self {
            Self::Held { holder, .. }
            | Self::Graced { holder, .. }
            | Self::Reclaimable { holder, .. } => holder,
        }
    }

    fn deadline(&self) -> Option<Instant> {
        match self {
            Self::Held { .. } => None,
            Self::Graced { deadline, .. } | Self::Reclaimable { deadline, .. } => Some(*deadline),
        }
    }

    fn into_writer(self) -> Option<Writer<Io>> {
        match self {
            Self::Held { writer, .. } | Self::Graced { writer, .. } => Some(writer),
            Self::Reclaimable { .. } => None,
        }
    }
}

/// How a take proceeds against the current state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Plan {
    InPlace(InPlace),
    /// Needs a new core control channel first.
    Attach {
        visible: bool,
        grid: TerminalGrid,
    },
}

/// A take decided without a new core attach.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum InPlace {
    Conflict,
    ReuseHidden,
    ReuseVisible,
    /// Moves the writer of the same client's earlier connection to the requesting viewer.
    ReclaimOwn,
}

/// Pure control state for one terminal.
pub(crate) struct ControlCore<Io> {
    epoch: u32,
    lease: Option<Lease<Io>>,
    last_control: Option<LastControl>,
    viewers: Vec<Viewer>,
    /// Mounted viewers that held control before. When the same client controls from another mount,
    /// they see another holder, not an earlier connection of their own to resume from.
    past_holders: HashSet<ViewerId>,
    pending: HashMap<TakeToken, TakeRequest>,
    next_token: u64,
}

impl<Io: LeaseIo> ControlCore<Io> {
    /// `last_control` is who controlled the terminal before this group started, when known.
    pub(crate) fn new(last_control: Option<LastControl>) -> Self {
        Self {
            epoch: 1,
            lease: None,
            last_control,
            viewers: Vec::new(),
            past_holders: HashSet::new(),
            pending: HashMap::new(),
            next_token: 1,
        }
    }

    /// A control group whose holder controlled the terminal before a Host daemon restart.
    pub(crate) fn handed_over(
        handed: HandedOverControl,
        pty: Option<PtyInstance>,
        now: Instant,
    ) -> Self {
        let mut core = Self::new(Some(LastControl {
            client: handed.client.clone(),
            pty,
            ended_paste: true,
        }));
        core.lease = Some(Lease::Reclaimable {
            client: handed.client,
            holder: handed.holder,
            pty,
            deadline: now + CONTROL_GRACE,
        });
        core
    }

    pub(crate) fn last_control(&self) -> Option<&LastControl> {
        self.last_control.as_ref()
    }

    pub(crate) fn epoch(&self) -> u32 {
        self.epoch
    }

    pub(crate) fn viewers(&self) -> &[Viewer] {
        &self.viewers
    }

    /// No viewers, no lease, and no take in flight: the group can be dropped.
    pub(crate) fn is_idle(&self) -> bool {
        self.viewers.is_empty() && self.lease.is_none() && self.pending.is_empty()
    }

    /// The next Control grace deadline, if a lease is waiting for its holder.
    pub(crate) fn next_deadline(&self) -> Option<Instant> {
        self.lease.as_ref().and_then(Lease::deadline)
    }

    pub(crate) fn connect(&mut self, viewer: Viewer) -> Broadcast {
        let id = viewer.id;
        if let Some(existing) = self.viewers.iter_mut().find(|v| v.id == id) {
            *existing = viewer;
        } else {
            self.viewers.push(viewer);
        }
        Broadcast {
            exclude: Some(id),
            cancel_uploads: false,
        }
    }

    pub(crate) fn leave(&mut self, id: ViewerId, departure: Departure, now: Instant) -> Broadcast {
        self.viewers.retain(|v| v.id != id);
        self.past_holders.remove(&id);
        let (client, holder, suspended, pty, writer) = match self.lease.take() {
            Some(Lease::Held {
                viewer,
                client,
                holder,
                suspended,
                pty,
                writer,
            }) if viewer == id => (client, holder, suspended, pty, writer),
            other => {
                self.lease = other;
                return Broadcast {
                    exclude: None,
                    cancel_uploads: false,
                };
            }
        };
        if !suspended && departure == Departure::ChannelClosed && client.caller.can_return() {
            self.lease = Some(Lease::Graced {
                client,
                holder,
                pty,
                deadline: now + CONTROL_GRACE,
                writer,
            });
            return Broadcast {
                exclude: None,
                cancel_uploads: false,
            };
        }
        self.end_writer(&client, writer);
        if !suspended {
            self.epoch = self.epoch.saturating_add(1);
        }
        Broadcast {
            exclude: None,
            cancel_uploads: !suspended,
        }
    }

    /// Records a mount's visibility. Hiding the holder suspends its lease.
    pub(crate) fn set_visibility(&mut self, id: ViewerId, visible: bool) -> Broadcast {
        for viewer in &mut self.viewers {
            if viewer.id == id {
                viewer.visible = visible;
            }
        }
        let mut bumped = false;
        if !visible
            && let Some(Lease::Held {
                viewer, suspended, ..
            }) = self.lease.as_mut()
            && *viewer == id
            && !*suspended
        {
            *suspended = true;
            self.epoch = self.epoch.saturating_add(1);
            bumped = true;
        }
        Broadcast {
            exclude: None,
            cancel_uploads: bumped,
        }
    }

    /// Ends a Control grace whose deadline passed.
    pub(crate) fn tick(&mut self, now: Instant) -> Option<Broadcast> {
        let expired = self
            .lease
            .as_ref()
            .and_then(Lease::deadline)
            .is_some_and(|deadline| deadline <= now);
        if !expired {
            return None;
        }
        self.end_lease();
        self.epoch = self.epoch.saturating_add(1);
        Some(Broadcast {
            exclude: None,
            cancel_uploads: true,
        })
    }

    pub(crate) fn begin_take(&mut self, request: TakeRequest) -> TakeStep {
        let Some(plan) = self.plan(&request) else {
            return TakeStep::Done(TakeOutcome::quiet(TakeResult::Unavailable));
        };
        match plan {
            Plan::Attach { grid, .. } => {
                let token = TakeToken(self.next_token);
                self.next_token += 1;
                self.pending.insert(token, request);
                TakeStep::Attach { token, grid }
            }
            Plan::InPlace(plan) => TakeStep::Done(self.apply_in_place(&request, plan)),
        }
    }

    /// Completes a take after its core attach; `io` is `None` when the attach failed. The take is
    /// planned again against the current state, because anything may have happened meanwhile.
    pub(crate) fn finish_take(&mut self, token: TakeToken, io: Option<Io>) -> TakeOutcome {
        let Some(request) = self.pending.remove(&token) else {
            if let Some(io) = io {
                io.close();
            }
            return TakeOutcome::quiet(TakeResult::Unavailable).disturbing();
        };
        // An attach that failed here may still have reached core.
        let Some(mut io) = io else {
            return TakeOutcome::quiet(TakeResult::Unavailable).disturbing();
        };
        match self.plan(&request) {
            None => {
                io.close();
                TakeOutcome::quiet(TakeResult::Unavailable).disturbing()
            }
            Some(Plan::InPlace(InPlace::Conflict)) => {
                io.close();
                TakeOutcome::quiet(TakeResult::Conflict).disturbing()
            }
            Some(Plan::Attach { visible, .. }) => {
                let Some(viewer) = self.viewer(request.viewer).cloned() else {
                    io.close();
                    return TakeOutcome::quiet(TakeResult::Unavailable).disturbing();
                };
                self.end_lease();
                if has_display(&request.display) {
                    io.apply_display(&request.display);
                }
                // The lease of another client ends its own paste.
                let paste = PasteTracker::new(
                    self.last_control
                        .as_ref()
                        .is_some_and(|last| last.client != viewer.client || last.ended_paste),
                );
                if visible {
                    self.last_control = Some(LastControl {
                        client: viewer.client.clone(),
                        pty: request.pty,
                        ended_paste: false,
                    });
                }
                self.past_holders.insert(viewer.id);
                self.lease = Some(Lease::Held {
                    viewer: viewer.id,
                    client: viewer.client,
                    holder: viewer.holder,
                    suspended: !visible,
                    pty: request.pty,
                    writer: Writer { io, paste },
                });
                if !visible {
                    return TakeOutcome::quiet(TakeResult::Taken);
                }
                self.epoch = self.epoch.saturating_add(1);
                TakeOutcome {
                    result: TakeResult::Taken,
                    broadcast: Some(Broadcast {
                        exclude: Some(request.viewer),
                        cancel_uploads: true,
                    }),
                    disturbed: false,
                }
            }
            Some(Plan::InPlace(plan)) => {
                io.close();
                self.apply_in_place(&request, plan)
            }
        }
    }

    /// Answers a take that [`TakeResult::Taken`] provisionally, now that core reported the PTY's
    /// grid after everything sent before it. `None` means the terminal did not answer.
    pub(crate) fn settle_take(&mut self, id: ViewerId, grid: Option<TerminalGrid>) -> TakeOutcome {
        let suspended = match &self.lease {
            Some(Lease::Held {
                viewer, suspended, ..
            }) if *viewer == id => *suspended,
            _ => return TakeOutcome::quiet(TakeResult::Conflict),
        };
        if grid.is_some() {
            return TakeOutcome::quiet(TakeResult::Taken);
        }
        self.fail_lease(!suspended);
        TakeOutcome {
            result: TakeResult::Unavailable,
            broadcast: Some(Broadcast {
                exclude: Some(id),
                cancel_uploads: !suspended,
            }),
            disturbed: false,
        }
    }

    /// The viewer that holds active control.
    pub(crate) fn active_viewer(&self) -> Option<ViewerId> {
        match &self.lease {
            Some(Lease::Held {
                viewer,
                suspended: false,
                ..
            }) => Some(*viewer),
            _ => None,
        }
    }

    /// The writer of a connected holder's lease.
    pub(crate) fn lease_io(&self) -> Option<&Io> {
        match &self.lease {
            Some(Lease::Held { writer, .. }) => Some(&writer.io),
            _ => None,
        }
    }

    pub(crate) fn holds(&self, id: ViewerId, epoch: u32) -> Result<(), InputRejection> {
        match &self.lease {
            Some(Lease::Held {
                viewer,
                suspended: false,
                ..
            }) if *viewer == id => {
                if self.epoch == epoch {
                    Ok(())
                } else {
                    Err(InputRejection::StaleEpoch)
                }
            }
            _ => Err(InputRejection::NotHeld),
        }
    }

    /// Whether the holder's program is inside a paste, where anything else would become its text.
    pub(crate) fn is_pasting(&self) -> bool {
        matches!(&self.lease, Some(Lease::Held { writer, .. }) if writer.paste.is_open())
    }

    pub(crate) fn input(
        &mut self,
        id: ViewerId,
        epoch: u32,
        data: &[u8],
        automatic: bool,
    ) -> Result<(), InputRejection> {
        self.holds(id, epoch)?;
        let written = match &mut self.lease {
            Some(Lease::Held { writer, .. }) => writer.input(data, automatic),
            _ => false,
        };
        if written {
            Ok(())
        } else {
            Err(InputRejection::Unavailable)
        }
    }

    /// Applies a viewer's resize when it holds control at `epoch`, or holds a suspended lease
    /// while hidden.
    pub(crate) fn resize(&self, id: ViewerId, epoch: u32, grid: TerminalGrid) -> bool {
        let visible = self.viewer(id).is_some_and(|v| v.visible);
        match &self.lease {
            Some(Lease::Held {
                viewer,
                suspended,
                writer,
                ..
            }) if *viewer == id => {
                let accepted = if *suspended {
                    !visible
                } else {
                    self.epoch == epoch
                };
                accepted && writer.io.resize(grid)
            }
            _ => false,
        }
    }

    pub(crate) fn apply_display(&mut self, id: ViewerId, display: &CoreDisplay) {
        if let Some(Lease::Held { viewer, writer, .. }) = self.lease.as_mut()
            && *viewer == id
        {
            writer.io.apply_display(display);
        }
    }

    pub(crate) fn owner_for(&self, id: ViewerId) -> ControlOwner {
        match &self.lease {
            Some(Lease::Held {
                suspended: true, ..
            })
            | None => ControlOwner::None,
            Some(Lease::Held {
                viewer,
                client,
                holder,
                ..
            }) => {
                let may_resume = |v: &Viewer| {
                    v.client == *client && *viewer < v.id && !self.past_holders.contains(&v.id)
                };
                if *viewer == id {
                    ControlOwner::SelfOwned
                } else if self.viewer(id).is_some_and(may_resume) {
                    // The client's earlier connection did not close yet; this one may resume.
                    ControlOwner::None
                } else {
                    self.other(id, client, holder)
                }
            }
            Some(lease) => {
                // A lease waiting for its holder is vacant from that holder's own point of view.
                let own = self.viewer(id).is_some_and(|v| &v.client == lease.client());
                if own {
                    ControlOwner::None
                } else {
                    self.other(id, lease.client(), lease.holder())
                }
            }
        }
    }

    fn other(&self, id: ViewerId, client: &Client, holder: &ControlHolder) -> ControlOwner {
        let same_device = self
            .viewer(id)
            .is_some_and(|v| v.client.caller.same_device(&client.caller));
        ControlOwner::Other {
            holder: holder.clone(),
            same_device,
        }
    }

    /// Visible viewers other than `id`'s app instance, at most one `Computer`, capped at
    /// [`MAX_RECORD_VIEWERS`].
    pub(crate) fn presence_for(&self, id: ViewerId) -> Vec<ControlHolder> {
        let own = self.viewer(id).map(|v| &v.client.caller);
        let mut seen = HashSet::new();
        let mut seen_computer = false;
        let mut out = Vec::new();
        for viewer in &self.viewers {
            if !viewer.visible || Some(&viewer.client.caller) == own {
                continue;
            }
            if matches!(viewer.holder, ControlHolder::Computer) {
                if seen_computer {
                    continue;
                }
                seen_computer = true;
            } else if !seen.insert(&viewer.client.caller) {
                continue;
            }
            out.push(viewer.holder.clone());
            if out.len() >= MAX_RECORD_VIEWERS {
                break;
            }
        }
        out
    }

    pub(crate) fn control_record(
        &self,
        id: ViewerId,
        mount_id: u32,
        take_id: u32,
        take: TakeResult,
        grid: Option<TerminalGrid>,
    ) -> DownstreamRecord {
        DownstreamRecord::Control {
            mount_id,
            epoch: self.epoch,
            take_id,
            take,
            grid,
            owner: self.owner_for(id),
            viewers: self.presence_for(id),
        }
    }

    pub(crate) fn is_observed_by_device(&self) -> bool {
        self.viewers
            .iter()
            .any(|v| v.visible && matches!(v.holder, ControlHolder::Device { .. }))
    }

    /// Releases control for a planned restart, returning who held it so the next Host daemon
    /// can wait for them.
    pub(crate) fn hand_over(&mut self) -> Option<HandedOverControl> {
        let lease = self.lease.take()?;
        let handed = match &lease {
            Lease::Held {
                suspended: true, ..
            } => None,
            lease => Some(HandedOverControl {
                client: lease.client().clone(),
                holder: lease.holder().clone(),
            }),
        };
        self.end(lease);
        handed
    }

    /// Closes the lease writer; the group is going away.
    pub(crate) fn shut_down(&mut self) {
        self.end_lease();
    }

    fn viewer(&self, id: ViewerId) -> Option<&Viewer> {
        self.viewers.iter().find(|v| v.id == id)
    }

    /// `None` when the requesting viewer is no longer mounted.
    fn plan(&self, request: &TakeRequest) -> Option<Plan> {
        let viewer = self.viewer(request.viewer)?;
        if !viewer.visible {
            return Some(self.plan_hidden(request));
        }
        let mine = &viewer.client;
        let resume = request.resume;
        // Whatever an older connection of the same client asked for, the client has moved on to the
        // one that holds control. Several panes of one connection still take from each other.
        if let Some(Lease::Held {
            viewer: holder,
            client,
            ..
        }) = &self.lease
            && client == mine
            && self
                .viewer(*holder)
                .is_some_and(|holder| holder.connection > viewer.connection)
        {
            return Some(Plan::InPlace(InPlace::Conflict));
        }
        let attach = Plan::Attach {
            visible: true,
            grid: request.grid,
        };
        // Nobody holds active control, so only the record of the last holder tells a returning
        // holder from a device that another one displaced (ADR-0095).
        let vacant = matches!(
            &self.lease,
            None | Some(Lease::Held {
                suspended: true,
                ..
            })
        );
        // A viewer that hid with control still has its writer, so its program is the same one unless
        // the process says otherwise.
        let own_writer = matches!(
            &self.lease,
            Some(Lease::Held { viewer, pty, .. })
                if *viewer == request.viewer && (pty.is_none() || request.pty.is_none())
        );
        let controlled_last = self.last_control.as_ref().is_some_and(|last| {
            last.client == *mine && (own_writer || same_program(last.pty, request.pty))
        });
        if resume && vacant && !controlled_last {
            return Some(Plan::InPlace(InPlace::Conflict));
        }
        Some(match &self.lease {
            Some(Lease::Held { viewer, .. }) if *viewer == request.viewer => {
                Plan::InPlace(InPlace::ReuseVisible)
            }
            Some(Lease::Graced { client, pty, .. }) if client == mine => {
                if same_program(*pty, request.pty) {
                    Plan::InPlace(InPlace::ReclaimOwn)
                } else if resume {
                    Plan::InPlace(InPlace::Conflict)
                } else {
                    attach
                }
            }
            Some(Lease::Reclaimable { client, pty, .. }) if client == mine => {
                if resume && !same_program(*pty, request.pty) {
                    Plan::InPlace(InPlace::Conflict)
                } else {
                    attach
                }
            }
            // The client is back before the Host daemon noticed that its old channel closed, so the
            // lease still names that connection. An older connection whose resume arrives late
            // never displaces the newer one.
            Some(Lease::Held {
                suspended: false,
                viewer,
                client,
                pty,
                ..
            }) if resume
                && client == mine
                && *viewer < request.viewer
                && same_program(*pty, request.pty) =>
            {
                Plan::InPlace(InPlace::ReclaimOwn)
            }
            Some(Lease::Held {
                suspended: true, ..
            })
            | None => attach,
            Some(_) if resume => Plan::InPlace(InPlace::Conflict),
            Some(_) => attach,
        })
    }

    fn plan_hidden(&self, request: &TakeRequest) -> Plan {
        if request.resume {
            return Plan::InPlace(InPlace::Conflict);
        }
        match &self.lease {
            Some(Lease::Held {
                viewer,
                suspended: true,
                ..
            }) if *viewer == request.viewer => Plan::InPlace(InPlace::ReuseHidden),
            Some(_) => Plan::InPlace(InPlace::Conflict),
            None if self
                .viewers
                .iter()
                .any(|v| v.id != request.viewer && v.visible) =>
            {
                Plan::InPlace(InPlace::Conflict)
            }
            None => Plan::Attach {
                visible: false,
                grid: request.grid,
            },
        }
    }

    /// Applies a plan that needs no new core attach.
    fn apply_in_place(&mut self, request: &TakeRequest, plan: InPlace) -> TakeOutcome {
        match plan {
            InPlace::Conflict => TakeOutcome::quiet(TakeResult::Conflict),
            InPlace::ReuseHidden => {
                if !self.resize_lease(request.grid) {
                    self.fail_lease(false);
                    return TakeOutcome::quiet(TakeResult::Unavailable);
                }
                self.lease_display(&request.display);
                TakeOutcome::quiet(TakeResult::Taken)
            }
            InPlace::ReuseVisible | InPlace::ReclaimOwn => {
                // A resuming holder compares the confirmed grid with its own and resizes itself.
                if !request.resume && !self.resize_lease(request.grid) {
                    self.fail_lease(true);
                    return TakeOutcome {
                        result: TakeResult::Unavailable,
                        broadcast: Some(Broadcast {
                            exclude: Some(request.viewer),
                            cancel_uploads: true,
                        }),
                        disturbed: false,
                    };
                }
                if matches!(plan, InPlace::ReclaimOwn) {
                    self.reclaim(request.viewer);
                } else if let Some(Lease::Held {
                    suspended,
                    client,
                    pty,
                    ..
                }) = self.lease.as_mut()
                {
                    *suspended = false;
                    *pty = request.pty;
                    self.last_control = Some(LastControl {
                        client: client.clone(),
                        pty: request.pty,
                        ended_paste: false,
                    });
                }
                self.lease_display(&request.display);
                self.epoch = self.epoch.saturating_add(1);
                TakeOutcome {
                    result: TakeResult::Taken,
                    broadcast: Some(Broadcast {
                        exclude: Some(request.viewer),
                        cancel_uploads: true,
                    }),
                    disturbed: false,
                }
            }
        }
    }

    fn reclaim(&mut self, id: ViewerId) {
        if let Some(
            Lease::Graced {
                client,
                holder,
                pty,
                writer,
                ..
            }
            | Lease::Held {
                client,
                holder,
                pty,
                writer,
                ..
            },
        ) = self.lease.take()
        {
            self.past_holders.insert(id);
            self.lease = Some(Lease::Held {
                viewer: id,
                client,
                holder,
                suspended: false,
                pty,
                writer,
            });
        }
    }

    fn resize_lease(&self, grid: TerminalGrid) -> bool {
        match &self.lease {
            Some(Lease::Held { writer, .. } | Lease::Graced { writer, .. }) => {
                writer.io.resize(grid)
            }
            _ => false,
        }
    }

    fn lease_display(&mut self, display: &CoreDisplay) {
        if !has_display(display) {
            return;
        }
        if let Some(Lease::Held { writer, .. } | Lease::Graced { writer, .. }) = self.lease.as_mut()
        {
            writer.io.apply_display(display);
        }
    }

    fn end_lease(&mut self) {
        if let Some(lease) = self.lease.take() {
            self.end(lease);
        }
    }

    fn end(&mut self, lease: Lease<Io>) {
        let client = lease.client().clone();
        if let Some(writer) = lease.into_writer() {
            self.end_writer(&client, writer);
        }
    }

    fn end_writer(&mut self, client: &Client, writer: Writer<Io>) {
        if writer.end()
            && let Some(last) = self.last_control.as_mut()
            && last.client == *client
        {
            last.ended_paste = true;
        }
    }

    fn fail_lease(&mut self, bump_epoch: bool) {
        self.end_lease();
        if bump_epoch {
            self.epoch = self.epoch.saturating_add(1);
        }
    }
}

#[cfg(test)]
#[path = "core_tests.rs"]
mod tests;
