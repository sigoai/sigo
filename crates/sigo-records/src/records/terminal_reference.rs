use crate::WireId;
use serde::{Deserialize, Serialize};
use sigo_types::id::{CoreId, EnvironmentId, TerminalId};

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalReference {
    pub environment_id: WireId<EnvironmentId>,
    pub core_id: WireId<CoreId>,
    pub address: WireId<TerminalId>,
}
