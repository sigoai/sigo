use super::machine::{apply_effect_tx, load_bot_state_conn};
use super::{StartupRecoveryReport, StoreError, TurnStore};
use crate::turn_machine::{TurnEffect, reconcile_on_startup as reconcile_machine};
use rusqlite::params;
use sigo_types::time::UnixMs;

impl TurnStore {
    /// Reconciles durable state immediately on Runtime boot before accepting RPC traffic.
    ///
    /// Decisions come from the pure [`crate::turn_machine::reconcile_on_startup`] state machine;
    /// this method only loads each Bot's durable state and applies the resulting atomic effects
    /// in one SQLite transaction:
    /// 1. Expires overdue `pending` DecisionCards (and fails their parked turns).
    /// 2. Transitions every `running` / `compacting` turn to `interrupted`, marks every
    ///    `in_flight` tool call as `uncertain` (`outcome_unknown`), and opens an `interrupted`
    ///    `Error` DecisionCard naming any uncertain external actions.
    /// 3. Preserves every `parked_decision` turn and its non-expired `pending` DecisionCard intact.
    pub fn reconcile_on_startup(
        &self,
        now_ms: i64,
        computer_name: &str,
    ) -> Result<StartupRecoveryReport, StoreError> {
        let computer_name = computer_name.to_owned();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            let mut report = StartupRecoveryReport::default();

            let bot_ids: Vec<String> = {
                let mut stmt =
                    tx.prepare("SELECT id FROM bot_bots ORDER BY created_at ASC, id ASC")?;
                let rows = stmt.query_map([], |row| row.get(0))?;
                let mut ids = Vec::new();
                for row in rows {
                    ids.push(row?);
                }
                ids
            };

            for bot_id in bot_ids {
                let Some(state) = load_bot_state_conn(&tx, &bot_id, &computer_name)? else {
                    continue;
                };
                let effects = reconcile_machine(state, UnixMs(now_ms));
                for effect in effects {
                    match &effect {
                        TurnEffect::ExpireDecisionCard { card, .. } => {
                            report.expired_cards.push(card.id.clone());
                        }
                        TurnEffect::InterruptTurn {
                            turn,
                            uncertain_tool_calls,
                            ..
                        } => {
                            report.interrupted_turns.push(turn.id.clone());
                            for call in uncertain_tool_calls {
                                report
                                    .uncertain_tools
                                    .push((call.call_id.clone(), call.tool_name.clone()));
                            }
                        }
                        _ => {}
                    }
                    apply_effect_tx(&tx, &effect)?;
                }
            }

            let preserved_parked: Vec<String> = {
                let mut stmt = tx.prepare(
                    "SELECT id FROM bot_turns
                     WHERE status = 'parked_decision'
                     ORDER BY started_at ASC",
                )?;
                let rows = stmt.query_map(params![], |row| row.get(0))?;
                let mut ids = Vec::new();
                for row in rows {
                    ids.push(row?);
                }
                ids
            };
            report.preserved_parked_turns = preserved_parked;

            tx.commit()?;
            Ok(report)
        })
    }
}
