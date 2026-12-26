//! Goes away with the last callers, in files that SIGO-1329 is changing.

use std::sync::Arc;

use serde_json::Value;
use sigo_store::StoreError;

use crate::core::BotCore;

pub(crate) mod store {
    use super::{StoreError, Value};
    use crate::turns::store::DecisionCardView;

    pub(crate) type BotTask = Value;

    #[expect(clippy::unnecessary_wraps, reason = "goes away with its caller")]
    pub(crate) fn apply_decision_answer_to_task_tx(
        _: &rusqlite::Connection,
        _: &str,
        _: &DecisionCardView,
        _: i64,
    ) -> Result<Option<BotTask>, StoreError> {
        Ok(None)
    }
}

pub struct TaskCoordinator;

impl TaskCoordinator {
    pub(crate) fn new(_: Arc<BotCore>) -> Arc<Self> {
        Arc::new(Self)
    }

    pub fn task_store(&self) -> &Self {
        self
    }

    pub fn list_tasks(&self, _: Option<&str>) -> Result<Vec<Value>, StoreError> {
        Ok(Vec::new())
    }

    pub fn list_delegated_answers(&self, _: &str) -> Result<Vec<Value>, StoreError> {
        Ok(Vec::new())
    }
}
