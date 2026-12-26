use super::{
    BTreeMap, CoreTerminal, DirectoryFreshness, HashMap, HashSet, HostProjectionState,
    IDENTITY_MISMATCH_WHY, MachineState, MachineTargetConnectionState, MachineView,
    ProjectedTerminal, TrackedMachine,
};
use sigo_types::id::CoreId;

pub(super) fn normalize_machine_state(
    state: &MachineState,
) -> (MachineTargetConnectionState, String) {
    let raw = state.as_str();
    match raw {
        "connected" => (
            MachineTargetConnectionState::Connected,
            "connected".to_owned(),
        ),
        "connecting" | "reconnecting" => {
            (MachineTargetConnectionState::Reconnecting, raw.to_owned())
        }
        "identity_mismatch" => (
            MachineTargetConnectionState::IdentityMismatch,
            "identity_mismatch".to_owned(),
        ),
        other => (MachineTargetConnectionState::Unreachable, other.to_owned()),
    }
}

pub(super) fn reconcile_host_machines(
    host: &mut HostProjectionState,
    incoming: &[MachineView],
    machine_terms_by_name: &mut HashMap<String, Vec<ProjectedTerminal>>,
    now: i64,
) {
    let mut grouped_by_id: BTreeMap<CoreId, Vec<&MachineView>> = BTreeMap::new();
    let mut mismatched_names: HashSet<String> = HashSet::new();

    for machine in incoming {
        if machine.name.is_empty() || machine.name.contains('/') || machine.id.is_empty() {
            continue;
        }
        let Ok(id) = machine.id.parse::<CoreId>() else {
            continue;
        };
        if let Some(bound_id) = host.name_bindings.get(&machine.name).cloned()
            && bound_id != id
        {
            // Permanent identity verification failed: lock old target as `identity_mismatch`,
            // block `machine.name`, and never bind or mix terminals from the impostor core.
            mismatched_names.insert(machine.name.clone());
            host.blocked_names.insert(machine.name.clone());
            if let Some(existing) = host.tracked_machines.get_mut(&bound_id) {
                existing.identity_locked = true;
                existing.state = MachineTargetConnectionState::IdentityMismatch;
                "identity_mismatch".clone_into(&mut existing.raw_state);
                existing.freshness = DirectoryFreshness::Stale;
                existing.since_ms = existing.since_ms.or(Some(now));
                existing.why = Some(IDENTITY_MISMATCH_WHY.to_owned());
                existing.expected_id = Some(bound_id);
                existing.actual_id = Some(id.clone());
            }
            continue;
        }
        grouped_by_id.entry(id).or_default().push(machine);
    }

    let mut seen_ids: HashSet<CoreId> = HashSet::new();
    for (id, entries) in grouped_by_id {
        seen_ids.insert(id.clone());
        let Some(chosen) = entries
            .iter()
            .copied()
            .find(|m| m.state == MachineState::Connected)
            .or_else(|| entries.first().copied())
        else {
            continue;
        };
        for entry in &entries {
            host.name_bindings.insert(entry.name.clone(), id.clone());
            if !mismatched_names.contains(&entry.name) {
                host.blocked_names.remove(&entry.name);
            }
        }

        let (normalized, raw_state) = normalize_machine_state(&chosen.state);
        let since_from_core = chosen
            .since_ms
            .map(|v| i64::try_from(v).unwrap_or(i64::MAX));

        if let Some(existing) = host.tracked_machines.get_mut(&id) {
            if existing.identity_locked && mismatched_names.contains(&existing.name) {
                continue;
            }
            let recovered = existing.state != MachineTargetConnectionState::Connected
                && normalized == MachineTargetConnectionState::Connected;
            existing.name.clone_from(&chosen.name);
            existing.state = normalized;
            existing.raw_state = raw_state;
            existing.host = (!chosen.host.is_empty()).then(|| chosen.host.clone());
            existing.version = (!chosen.version.is_empty()).then(|| chosen.version.clone());
            existing.identity_locked = false;
            existing.expected_id = None;
            existing.actual_id = None;

            if normalized == MachineTargetConnectionState::Connected {
                existing.freshness = DirectoryFreshness::Fresh;
                existing.since_ms = None;
                existing.why = None;
                existing.last_synced_at_ms = Some(now);
                if recovered {
                    existing.generation = existing.generation.saturating_add(1);
                }
                let terms = machine_terms_by_name
                    .remove(&chosen.name)
                    .unwrap_or_default();
                host.machine_terminals.insert(id.clone(), terms);
            } else {
                existing.freshness = DirectoryFreshness::Stale;
                existing.since_ms = since_from_core.or(existing.since_ms).or(Some(now));
                existing.why.clone_from(&chosen.why);
                // Preserve pre-disconnect terminals so UI panes do not unmount while offline.
            }
        } else {
            let connected = normalized == MachineTargetConnectionState::Connected;
            let record = TrackedMachine {
                id: id.clone(),
                name: chosen.name.clone(),
                state: normalized,
                raw_state,
                freshness: if connected {
                    DirectoryFreshness::Fresh
                } else {
                    DirectoryFreshness::Stale
                },
                since_ms: if connected {
                    None
                } else {
                    since_from_core.or(Some(now))
                },
                why: if connected { None } else { chosen.why.clone() },
                host: (!chosen.host.is_empty()).then(|| chosen.host.clone()),
                version: (!chosen.version.is_empty()).then(|| chosen.version.clone()),
                generation: u64::from(connected),
                last_synced_at_ms: connected.then_some(now),
                identity_locked: false,
                expected_id: None,
                actual_id: None,
            };
            host.tracked_machines.insert(id.clone(), record);
            let terms = machine_terms_by_name
                .remove(&chosen.name)
                .unwrap_or_default();
            host.machine_terminals.insert(id, terms);
        }
    }

    // Prune removed non-locked machines while keeping identity-locked targets visible.
    let to_remove: Vec<CoreId> = host
        .tracked_machines
        .iter()
        .filter(|(id, record)| !seen_ids.contains(*id) && !record.identity_locked)
        .map(|(id, _)| id.clone())
        .collect();
    for id in to_remove {
        host.tracked_machines.remove(&id);
        host.machine_terminals.remove(&id);
        host.name_bindings.retain(|name, bound_id| {
            let keep = bound_id != &id;
            if !keep {
                host.blocked_names.remove(name);
            }
            keep
        });
    }
}

pub(crate) fn project_core_terminal(term: &CoreTerminal) -> Option<ProjectedTerminal> {
    crate::terminal_directory::project_terminal(term)
}

impl TrackedMachine {
    pub(super) fn to_projected_machine(&self) -> super::ProjectedMachineTarget {
        super::ProjectedMachineTarget {
            id: self.id.clone(),
            name: self.name.clone(),
            state: if self.identity_locked {
                "identity_mismatch".to_owned()
            } else {
                self.raw_state.clone()
            },
            raw_state: Some(self.raw_state.clone()),
            since_ms: self.since_ms,
            why: self.why.clone(),
            host: self.host.clone(),
            version: self.version.clone(),
            generation: Some(self.generation),
            last_synced_at_ms: self.last_synced_at_ms,
            expected_id: self.expected_id.clone(),
            actual_id: self.actual_id.clone(),
        }
    }

    pub(super) fn to_machine_status(&self, source_core_id: &CoreId) -> super::MachineTargetStatus {
        super::MachineTargetStatus {
            id: self.id.clone(),
            name: self.name.clone(),
            source_core_id: source_core_id.clone(),
            state: self.state,
            raw_state: Some(self.raw_state.clone()),
            freshness: self.freshness,
            since_ms: self.since_ms,
            why: self.why.clone(),
            host: self.host.clone(),
            version: self.version.clone(),
            generation: Some(self.generation),
            last_synced_at_ms: self.last_synced_at_ms,
            expected_id: self.expected_id.clone(),
            actual_id: self.actual_id.clone(),
        }
    }
}
