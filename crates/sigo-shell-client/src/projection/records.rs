use sigo_types::id::DeviceId;

use super::{
    ActiveScene, BTreeMap, ComputerMetadataInput, ComputerOfflineState, ComputerRecord, CoreId,
    DirectoryFreshnessKind, EnvironmentDirectoryInfo, EnvironmentStreamEvent, InboxMarkActionKind,
    InboxSnapshotInfo, InboxStreamEvent, OperationApprovalStateKind, ProjectedCoreDirectoryInfo,
    ProjectedMachineTargetInfo, ProjectedTerminalInfo, TargetLayout, TerminalId,
};

use crate::waiting::{DeviceAnswer, DeviceRequest};

/// More than anybody answers while a card is open.
const ANSWERED_DEVICES_KEPT: usize = 16;

impl ComputerRecord {
    pub(super) fn new(meta: ComputerMetadataInput) -> Self {
        Self {
            meta,
            listed: false,
            meta_before_offline: None,
            directory: None,
            machines: BTreeMap::new(),
            freshness: DirectoryFreshnessKind::Fresh,
            layouts: BTreeMap::new(),
            inbox: InboxSnapshotInfo::default(),
            inbox_entries: BTreeMap::new(),
            bots: Vec::new(),
            first_bot: None,
            local_tasks: Vec::new(),
            bot_asks: BTreeMap::new(),
            device_requests: Vec::new(),
            answered_devices: Vec::new(),
            problems: BTreeMap::new(),
        }
    }

    pub(super) fn mark_offline(&mut self, offline: ComputerOfflineState) {
        if self.meta.online {
            self.meta_before_offline = Some(self.meta.clone());
        }
        self.meta.online = false;
        self.meta.service_online = false;
        self.meta.status = String::from("offline");
        self.meta.can_create = false;
        if !offline.status_message.is_empty() {
            self.meta.status_message = offline.status_message;
        }
        if offline.last_seen_at_ms.is_some() {
            self.meta.last_seen_at_ms = offline.last_seen_at_ms;
        }
    }

    pub(super) fn apply_directory_snapshot(&mut self, dir: EnvironmentDirectoryInfo) {
        self.freshness = dir.freshness;
        for core in &dir.cores {
            if let Some(machine) = &core.machine {
                self.machines.insert(machine.id.clone(), machine.clone());
            }
        }
        self.directory = Some(dir);
    }

    pub(super) fn apply_directory_event(&mut self, event: EnvironmentStreamEvent) {
        match event {
            EnvironmentStreamEvent::Snapshot {
                directory,
                machines,
                ..
            } => {
                self.machines.clear();
                for machine in machines {
                    self.machines.insert(machine.id.clone(), machine);
                }
                if let Some(dir) = directory {
                    self.apply_directory_snapshot(*dir);
                }
            }
            EnvironmentStreamEvent::Delta {
                core_id,
                upserts,
                removes,
                core,
                remove_core,
                freshness,
                ..
            } => {
                self.freshness = freshness;
                let dir = self
                    .directory
                    .get_or_insert_with(|| EnvironmentDirectoryInfo {
                        environment_id: self.meta.environment_id.clone(),
                        name: self.meta.name.clone(),
                        freshness,
                        core_status: None,
                        cores: Vec::new(),
                    });
                dir.freshness = freshness;
                if remove_core {
                    dir.cores.retain(|c| c.core_id != core_id);
                    return;
                }
                if let Some(updated_core) = core {
                    if let Some(machine) = &updated_core.machine {
                        self.machines.insert(machine.id.clone(), machine.clone());
                    }
                    if let Some(existing) = dir.cores.iter_mut().find(|c| c.core_id == core_id) {
                        *existing = *updated_core;
                    } else {
                        dir.cores.push(*updated_core);
                    }
                    return;
                }
                let target_core =
                    if let Some(existing) = dir.cores.iter_mut().find(|c| c.core_id == core_id) {
                        existing
                    } else {
                        dir.cores.push(ProjectedCoreDirectoryInfo {
                            core_id: core_id.clone(),
                            name: core_id.to_string(),
                            machine: None,
                            freshness,
                            terminals: Vec::new(),
                        });
                        // The push immediately above guarantees `last_mut()` is `Some`.
                        let Some(last) = dir.cores.last_mut() else {
                            return;
                        };
                        last
                    };
                target_core.freshness = freshness;
                for removed_id in &removes {
                    target_core
                        .terminals
                        .retain(|t| t.terminal_id != *removed_id);
                }
                for upserted in upserts {
                    if let Some(existing) = target_core
                        .terminals
                        .iter_mut()
                        .find(|t| t.terminal_id == upserted.terminal_id)
                    {
                        *existing = upserted;
                    } else {
                        target_core.terminals.push(upserted);
                    }
                }
            }
            EnvironmentStreamEvent::StatusUpdate {
                local_core,
                freshness,
                machines,
                has_machines,
                ..
            } => {
                self.freshness = freshness;
                if has_machines {
                    self.machines.clear();
                    for machine in machines {
                        self.machines.insert(machine.id.clone(), machine);
                    }
                }
                if let Some(dir) = self.directory.as_mut() {
                    dir.freshness = freshness;
                    if local_core.is_some() {
                        dir.core_status = local_core;
                    }
                }
            }
            EnvironmentStreamEvent::Heartbeat { .. }
            | EnvironmentStreamEvent::CaughtUp { .. }
            | EnvironmentStreamEvent::ExplainerReady(_) => {}
        }
    }

    pub(super) fn apply_inbox_snapshot(&mut self, snapshot: InboxSnapshotInfo) {
        self.inbox_entries.clear();
        for entry in &snapshot.entries {
            self.inbox_entries.insert(
                (entry.core_id.clone(), entry.terminal_id.clone()),
                entry.clone(),
            );
        }
        self.inbox = snapshot;
    }

    /// Ends requests that ran out while their Host could not say so. A connected Computer keeps its
    /// own clock, which may differ from this one. Returns whether a request ended.
    pub(super) fn expire_approvals(&mut self, now_ms: u64) -> bool {
        if self.meta.online && !self.meta.is_self {
            return false;
        }
        let mut changed = false;
        for approval in &mut self.inbox.approvals {
            if approval.state == OperationApprovalStateKind::Pending
                && approval.expires_at <= now_ms
            {
                approval.state = OperationApprovalStateKind::Expired;
                changed = true;
            }
        }
        changed
    }

    /// Takes what the Computer says about new devices, and keeps how those ended that are gone.
    pub(super) fn answer_device_requests(&mut self, answer: DeviceAnswer) -> bool {
        let DeviceAnswer {
            requests,
            trusted,
            refused,
        } = answer;
        let asks = |id: &DeviceId| requests.iter().any(|request| request.device_id == *id);
        let mut answered = self.answered_devices.clone();
        answered.retain(|(id, _)| !asks(id));
        for DeviceRequest { device_id, .. } in &self.device_requests {
            if asks(device_id) {
                continue;
            }
            if trusted.contains(device_id) {
                answered.push((device_id.clone(), true));
            } else if refused.contains(device_id) {
                answered.push((device_id.clone(), false));
            }
        }
        answered.drain(..answered.len().saturating_sub(ANSWERED_DEVICES_KEPT));
        let changed = self.device_requests != requests || self.answered_devices != answered;
        self.device_requests = requests;
        self.answered_devices = answered;
        changed
    }

    /// Drops the new devices whose time ran out. Returns whether one did.
    pub(super) fn expire_device_requests(&mut self, now_ms: i64) -> bool {
        let before = self.device_requests.len();
        self.device_requests
            .retain(|request| request.expires_at_ms > now_ms);
        self.device_requests.len() != before
    }

    /// Shows a mark its Host accepted. A turn that finished meanwhile is not the marked one.
    pub(super) fn mark_inbox_entry(
        &mut self,
        key: &(CoreId, TerminalId),
        turn: u64,
        action: InboxMarkActionKind,
    ) {
        let Some(entry) = self.inbox_entries.get_mut(key) else {
            return;
        };
        let mark = &mut entry.mark;
        match action {
            InboxMarkActionKind::Read | InboxMarkActionKind::Unread if entry.turn != turn => return,
            InboxMarkActionKind::Read => {
                mark.read = true;
                // A finished turn that was seen is idle, as its Host will say (`herdr.seen`).
                // The reported state stays: the Host matches later marks by it.
                if entry.group == "Done" {
                    "Idle".clone_into(&mut entry.group);
                }
            }
            InboxMarkActionKind::Unread => mark.read = false,
            InboxMarkActionKind::Mute => mark.muted = true,
            InboxMarkActionKind::Unmute => mark.muted = false,
            InboxMarkActionKind::Pin => mark.pinned = true,
            InboxMarkActionKind::Unpin => mark.pinned = false,
            // The Host chose the time, and its stream brings it.
            InboxMarkActionKind::Snooze => mark.snoozed_until = Some(u64::MAX),
            InboxMarkActionKind::Unsnooze => mark.snoozed_until = None,
        }
        self.inbox.entries = self.inbox_entries.values().cloned().collect();
    }

    pub(super) fn apply_inbox_event(&mut self, event: InboxStreamEvent) {
        // A stream that reconnects by itself is the only sign that the Computer is back.
        if let Some(meta) = self.meta_before_offline.take() {
            self.meta = meta;
        }
        match event {
            InboxStreamEvent::Snapshot { snapshot, .. } => {
                self.apply_inbox_snapshot(*snapshot);
            }
            InboxStreamEvent::Entry { entry, .. } => {
                let detail = *entry;
                let key = (detail.core_id.clone(), detail.terminal_id.clone());
                self.inbox_entries.insert(key, detail);
                self.inbox.entries = self.inbox_entries.values().cloned().collect();
            }
            InboxStreamEvent::Removed {
                core_id,
                terminal_id,
                ..
            } => {
                self.inbox_entries.remove(&(core_id, terminal_id));
                self.inbox.entries = self.inbox_entries.values().cloned().collect();
            }
            InboxStreamEvent::Resumed { .. } => {}
        }
    }

    /// The Remote machine that runs `core_id`. One that went offline is known by its machine alone,
    /// whose ID is also the ID of its core.
    pub(super) fn machine_of_core(&self, core_id: &CoreId) -> Option<&ProjectedMachineTargetInfo> {
        let listed = self
            .directory
            .iter()
            .flat_map(|directory| &directory.cores)
            .find(|core| &core.core_id == core_id)
            .and_then(|core| core.machine.as_ref());
        listed
            .map(|machine| self.machines.get(&machine.id).unwrap_or(machine))
            .or_else(|| self.machines.get(core_id))
    }

    pub(super) fn lists_core(&self, core_id: &CoreId) -> bool {
        self.directory.as_ref().is_none_or(|directory| {
            directory.cores.iter().any(|core| &core.core_id == core_id)
                || self.machines.contains_key(core_id)
        })
    }

    /// The layouts to list: the Computer's own, then each Remote machine's by name.
    pub(super) fn target_layouts(&self, active: Option<&ActiveScene>) -> Vec<TargetLayout> {
        let front = active
            .filter(|active| active.environment_id == self.meta.environment_id)
            .map(|active| TargetLayout::from(&active.scene));
        let front_core = front.as_ref().map(|layout| layout.core_id.clone());
        let mut layouts: Vec<TargetLayout> = self
            .layouts
            .iter()
            .filter(|(core_id, _)| front_core.as_ref() != Some(core_id) && self.lists_core(core_id))
            .map(|(_, layout)| layout.clone())
            .chain(front)
            .collect();
        layouts.sort_by_cached_key(|layout| {
            (
                self.machine_of_core(&layout.core_id)
                    .map(|machine| machine.name.clone()),
                layout.core_id.clone(),
            )
        });
        layouts
    }

    /// Terminals by id. Terminal ids repeat across cores, so those of `scene_core_id` win.
    pub(super) fn terminal_lookup(
        &self,
        scene_core_id: &CoreId,
    ) -> BTreeMap<TerminalId, (&ProjectedCoreDirectoryInfo, &ProjectedTerminalInfo)> {
        let mut map = BTreeMap::new();
        if let Some(dir) = &self.directory {
            for core in &dir.cores {
                for term in &core.terminals {
                    if &core.core_id == scene_core_id || !map.contains_key(&term.terminal_id) {
                        map.insert(term.terminal_id.clone(), (core, term));
                    }
                }
            }
        }
        map
    }
}
