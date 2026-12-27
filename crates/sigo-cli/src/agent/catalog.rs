use std::collections::HashMap;

use sigo_inbox::InboxEntry;
use sigo_records::reference::{
    ReferenceComputer, ReferencePane, ReferenceSpace, ReferenceTab, ReferenceTarget,
};
use sigo_types::id::{CoreId, EnvironmentId, TerminalId};

pub(super) type EntryKey = (EnvironmentId, CoreId, TerminalId);

pub(super) fn entry_key(
    computer_id: &EnvironmentId,
    target_id: &CoreId,
    address: &TerminalId,
) -> EntryKey {
    (computer_id.clone(), target_id.clone(), address.clone())
}

pub(super) fn build_agent_catalog(
    catalog: &[ReferenceComputer],
    entries: &HashMap<EntryKey, InboxEntry>,
) -> Vec<ReferenceComputer> {
    catalog
        .iter()
        .map(|computer| ReferenceComputer {
            id: computer.id.clone(),
            name: computer.name.clone(),
            targets: computer
                .targets
                .iter()
                .map(|target| ReferenceTarget {
                    id: target.id.clone(),
                    name: target.name.clone(),
                    default: target.default,
                    socket_path: target.socket_path.clone(),
                    spaces: target
                        .spaces
                        .iter()
                        .map(|space| ReferenceSpace {
                            id: space.id.clone(),
                            name: space.name.clone(),
                            checkout_directory: space.checkout_directory.clone(),
                            tabs: space
                                .tabs
                                .iter()
                                .map(|tab| ReferenceTab {
                                    id: tab.id.clone(),
                                    name: tab.name.clone(),
                                    panes: tab
                                        .panes
                                        .iter()
                                        .filter_map(|pane| {
                                            let addr =
                                                pane.terminal_address.as_ref()?.try_id().ok()?;
                                            let entry = entries.get(&entry_key(
                                                &computer.id.try_id().ok()?,
                                                &target.id.try_id().ok()?,
                                                &addr,
                                            ))?;
                                            Some(ReferencePane {
                                                id: pane.id.clone(),
                                                name: Some(entry.title.clone()),
                                                terminal_address: pane.terminal_address.clone(),
                                            })
                                        })
                                        .collect(),
                                })
                                .collect(),
                        })
                        .collect(),
                })
                .collect(),
        })
        .collect()
}
