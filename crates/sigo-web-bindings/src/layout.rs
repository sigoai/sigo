//! `LayoutScene` for JavaScript.

#![expect(
    clippy::needless_pass_by_value,
    reason = "wasm-bindgen passes optional strings and lists by value"
)]

use std::collections::BTreeMap;

use js_sys::JSON;
use serde_json::json;
use sigo_layout_machine as engine;
use sigo_layout_machine::{
    ClosedEntry, LayoutIntent, PaneSource, SplitDirection, VersionedLayoutDocument,
    WorkbenchSceneMachine, plan_pane_to_new_tab, plan_pane_to_tab,
};
use sigo_types::id::{PaneId, TerminalId};
use wasm_bindgen::prelude::*;

#[wasm_bindgen(typescript_custom_section)]
const TYPES: &str = r#"
/** What was just closed or opened again. `seq` changes whenever its text does. */
export interface CloseNotice {
  readonly seq: number;
  readonly variant: "offer" | "several" | "space" | "fallback" | "partial" | "failed" | "stuck";
  readonly text: string;
  readonly detail: string | null;
  readonly canUndo: boolean;
}

/** The body of the `restore-closed` layout intent. */
export interface RestoreClosed {
  readonly id: string;
  readonly closedSpace: unknown;
  readonly paneId?: string;
  readonly spaceIndex: number;
  readonly tabIndex: number;
  readonly sharedTerminals: string[];
}

/** The edits that move a pane, to apply in order, and where it is afterwards. */
export interface PaneMove {
  readonly tabId: string;
  readonly paneId: string;
  /** Layout intents. */
  readonly intents: readonly unknown[];
}
"#;

/// Plain JavaScript data, through JSON.
pub(crate) fn data(value: &serde_json::Value) -> JsValue {
    // `serde_json` writes valid JSON, so parsing it cannot fail.
    JSON::parse(&value.to_string()).unwrap_or(JsValue::UNDEFINED)
}

/// A tab or a pane as it was before it closed.
#[wasm_bindgen]
pub struct ClosedPlace {
    inner: ClosedEntry,
}

#[wasm_bindgen]
impl ClosedPlace {
    /// Terminals that no pane shows any more once it is closed.
    #[wasm_bindgen(getter)]
    pub fn terminals(&self) -> Vec<String> {
        self.inner
            .hidden_terminals()
            .into_iter()
            .map(TerminalId::into_inner)
            .collect()
    }

    #[wasm_bindgen(getter, js_name = terminalCount)]
    pub fn terminal_count(&self) -> usize {
        self.inner.terminal_count()
    }

    #[wasm_bindgen(unchecked_return_type = "RestoreClosed")]
    pub fn restore(&self) -> JsValue {
        data(&restore_json(&self.inner))
    }
}

/// The fields of the `restore-closed` intent of the layout contract.
fn restore_json(entry: &ClosedEntry) -> serde_json::Value {
    let space: serde_json::Value =
        serde_json::from_str(&entry.closed_space_json).unwrap_or_default();
    let intent = json!({
        "id": entry.id,
        "closedSpace": space,
        "spaceIndex": entry.space_index,
        "tabIndex": entry.tab_index,
        "sharedTerminals": entry.shared_terminals,
    });
    match (intent, &entry.pane_id) {
        (serde_json::Value::Object(mut fields), Some(pane_id)) => {
            fields.insert("paneId".to_owned(), json!(pane_id));
            serde_json::Value::Object(fields)
        }
        (intent, _) => intent,
    }
}

/// The layout intents of a plan, as the contract has them.
fn intent_json(intent: &LayoutIntent) -> Result<serde_json::Value, JsError> {
    let LayoutIntent::RestoreClosed { entry } = intent else {
        return Ok(serde_json::to_value(intent)?);
    };
    let mut fields = restore_json(entry);
    if let Some(fields) = fields.as_object_mut() {
        fields.insert("kind".to_owned(), json!("restore-closed"));
    }
    Ok(fields)
}

/// The Spaces of one core as this page shows them: which tab and pane are in front, and what was
/// closed. The layout itself belongs to the core; `apply` brings each version of it.
#[wasm_bindgen]
#[derive(Default)]
pub struct LayoutScene {
    inner: WorkbenchSceneMachine,
}

#[wasm_bindgen]
impl LayoutScene {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self::default()
    }

    /// Returns false, and changes nothing, for an older version than the one it has.
    pub fn apply(
        &mut self,
        version: u32,
        #[wasm_bindgen(js_name = valueJson)] value_json: Option<String>,
    ) -> Result<bool, JsError> {
        let version = u64::from(version);
        if version < self.inner.document().version {
            return Ok(false);
        }
        let document = VersionedLayoutDocument::from_json(version, value_json.as_deref())?;
        self.inner.apply_document(document);
        Ok(true)
    }

    #[wasm_bindgen(js_name = selectTab)]
    pub fn select_tab(
        &mut self,
        #[wasm_bindgen(js_name = spaceId)] raw_space: &str,
        #[wasm_bindgen(js_name = tabId)] raw_tab: &str,
    ) -> bool {
        let (Ok(space_id), Ok(tab_id)) = (raw_space.parse(), raw_tab.parse()) else {
            return false;
        };
        self.inner.select_tab(&space_id, &tab_id)
    }

    #[wasm_bindgen(js_name = frontTab)]
    pub fn front_tab(&self, #[wasm_bindgen(js_name = spaceId)] raw_space: &str) -> Option<String> {
        self.inner
            .front_tab_in_space(&raw_space.parse().ok()?)
            .map(ToString::to_string)
    }

    /// Focuses a pane of the tab in front.
    #[wasm_bindgen(js_name = focusPane)]
    pub fn focus_pane(&mut self, #[wasm_bindgen(js_name = paneId)] raw_pane: &str) -> bool {
        raw_pane
            .parse()
            .is_ok_and(|pane| self.inner.focus_pane(&pane))
    }

    #[wasm_bindgen(js_name = focusedPane)]
    pub fn focused_pane(&self, #[wasm_bindgen(js_name = tabId)] raw_tab: &str) -> Option<String> {
        self.inner
            .focused_pane_in_tab(&raw_tab.parse().ok()?)
            .map(ToString::to_string)
    }

    /// A terminal shows over the panes. Its program does not end with the pane that it had.
    #[wasm_bindgen(js_name = openPeek)]
    pub fn open_peek(&mut self, #[wasm_bindgen(js_name = terminalId)] raw_terminal: String) {
        // The page draws the peek itself; only which terminal it shows matters to the scene.
        let Ok(terminal_id) = raw_terminal.parse() else {
            return;
        };
        self.inner.open_peek(
            terminal_id,
            String::new(),
            None,
            engine::AgentState::Idle,
            0,
            0,
            Vec::new(),
        );
    }

    #[wasm_bindgen(js_name = closePeek)]
    pub fn close_peek(&mut self) {
        self.inner.close_peek();
    }

    /// The nearest pane on that side of the focused one, in the tab in front.
    #[wasm_bindgen(js_name = paneToward)]
    pub fn pane_toward(
        &self,
        #[wasm_bindgen(unchecked_param_type = "\"left\" | \"right\" | \"up\" | \"down\"")]
        direction: &str,
    ) -> Option<String> {
        let direction = match direction {
            "left" => SplitDirection::Left,
            "right" => SplitDirection::Right,
            "up" => SplitDirection::Up,
            "down" => SplitDirection::Down,
            _ => return None,
        };
        self.inner.pane_toward(direction).map(PaneId::into_inner)
    }

    /// The edits that move a pane into another tab of its Space, or into a new one without
    /// `targetTabId`. Undefined when it cannot leave its tab. `id` is a new UUID.
    #[wasm_bindgen(js_name = planPaneMove, unchecked_return_type = "PaneMove | undefined")]
    pub fn plan_pane_move(
        &self,
        id: &str,
        #[wasm_bindgen(js_name = spaceId)] raw_space: &str,
        #[wasm_bindgen(js_name = tabId)] raw_tab: &str,
        #[wasm_bindgen(js_name = paneId)] raw_pane: &str,
        #[wasm_bindgen(js_name = targetTabId)] raw_target_tab: Option<String>,
    ) -> Result<JsValue, JsError> {
        let (Ok(id), Ok(space), Ok(tab), Ok(pane), Ok(target)) = (
            id.parse(),
            raw_space.parse(),
            raw_tab.parse(),
            raw_pane.parse(),
            raw_target_tab.map(|target| target.parse()).transpose(),
        ) else {
            return Ok(JsValue::UNDEFINED);
        };
        let model = self.inner.model();
        let source = PaneSource {
            space_id: &space,
            tab_id: &tab,
            pane_id: &pane,
        };
        let plan = match target {
            Some(target) => plan_pane_to_tab(model, source, &target, &id),
            None => plan_pane_to_new_tab(model, source, &id),
        };
        let Ok(plan) = plan else {
            return Ok(JsValue::UNDEFINED);
        };
        let intents = plan
            .intents
            .iter()
            .map(intent_json)
            .collect::<Result<Vec<_>, _>>()?;
        Ok(data(&json!({
            "tabId": plan.tab_id,
            "paneId": plan.pane_id,
            "intents": intents,
        })))
    }

    /// Remembers a tab, or one of its panes, before it closes. `titlesJson` has the shown title of
    /// each terminal by its id; `restoreId` is a new UUID.
    #[wasm_bindgen(js_name = captureClose)]
    pub fn capture_close(
        &self,
        #[wasm_bindgen(js_name = restoreId)] raw_restore: String,
        #[wasm_bindgen(js_name = spaceId)] raw_space: &str,
        #[wasm_bindgen(js_name = tabId)] raw_tab: &str,
        #[wasm_bindgen(js_name = paneId)] raw_pane: Option<String>,
        #[wasm_bindgen(js_name = titlesJson)] titles_json: &str,
    ) -> Result<Option<ClosedPlace>, JsError> {
        let titles: BTreeMap<TerminalId, String> = serde_json::from_str(titles_json)?;
        let (Ok(restore), Ok(space), Ok(tab), Ok(pane)) = (
            raw_restore.parse(),
            raw_space.parse(),
            raw_tab.parse(),
            raw_pane.map(|pane| pane.parse()).transpose(),
        ) else {
            return Ok(None);
        };
        let raw = self.inner.document().raw.as_ref();
        let mut closed = raw.and_then(|raw| {
            engine::capture_closed_entry(raw, restore, &space, &tab, pane.as_ref(), |terminal_id| {
                titles.get(terminal_id).cloned()
            })
        });
        if let Some(entry) = closed.as_mut().filter(|entry| entry.is_tab) {
            entry.focused_pane_id = self.inner.focused_pane_in_tab(&tab).cloned();
        }
        Ok(closed.map(|inner| ClosedPlace { inner }))
    }

    /// The core closed it. `apply` its answer first: with its last tab the whole Space is closed.
    #[wasm_bindgen(js_name = recordClosed)]
    pub fn record_closed(
        &mut self,
        closed: ClosedPlace,
        #[wasm_bindgen(js_name = spaceId)] raw_space: &str,
        #[wasm_bindgen(js_name = spaceName)] space_name: &str,
    ) {
        let Ok(space) = raw_space.parse() else {
            return;
        };
        self.inner.record_closed(closed.inner);
        if self.inner.model().space(&space).is_none() {
            self.inner.note_space_closed(space_name);
        }
    }

    /// Keep the tabs of one Space together, even when they exceed the individual close limit.
    #[wasm_bindgen(js_name = recordClosedSpace)]
    pub fn record_closed_space(
        &mut self,
        closed: Vec<ClosedPlace>,
        #[wasm_bindgen(js_name = spaceName)] space_name: &str,
        agents: Vec<String>,
    ) {
        let entries = closed.into_iter().map(|place| place.inner).collect();
        self.inner.record_closed_space(entries, space_name, |id| {
            agents.iter().any(|agent| agent == id.as_str())
        });
    }

    /// What `Undo` opens again next.
    #[wasm_bindgen(js_name = lastClosed)]
    pub fn last_closed(&self) -> Option<ClosedPlace> {
        let inner = self.inner.closed_history().last().cloned()?;
        Some(ClosedPlace { inner })
    }

    /// How many closes in a row made up the Space that `Undo` opens again, if it was a Space.
    #[wasm_bindgen(js_name = closedSpaceLength)]
    pub fn closed_space_len(&self) -> Option<usize> {
        self.inner.closed_space_len()
    }

    /// The core answered the restore of `lastClosed()`; the next one can be restored.
    #[wasm_bindgen(js_name = popClosed)]
    pub fn pop_closed(&mut self) {
        let _ = self.inner.pop_closed();
    }

    /// Says how the restore of one tab or pane went. `exited` counts programs that had ended.
    #[wasm_bindgen(js_name = recordRestored)]
    pub fn record_restored(
        &mut self,
        closed: &ClosedPlace,
        restored: bool,
        moved: bool,
        exited: u32,
    ) {
        self.inner
            .record_restore_outcome(&closed.inner, restored, moved, exited);
    }

    /// Says how the restore of a whole Space went, in terminals.
    #[wasm_bindgen(js_name = recordSpaceRestored)]
    pub fn record_space_restored(&mut self, open: usize, ended: usize) {
        self.inner.record_space_restore_outcome(open, ended);
    }

    #[wasm_bindgen(getter, unchecked_return_type = "CloseNotice | undefined")]
    pub fn notice(&self) -> JsValue {
        self.inner
            .undo_toast()
            .map_or(JsValue::UNDEFINED, |notice| {
                data(&json!({
                    "seq": notice.seq,
                    "variant": notice.variant,
                    "text": notice.text,
                    "detail": notice.detail,
                    "canUndo": notice.can_undo,
                }))
            })
    }

    /// The notice with this `seq` was shown for its full time. Nothing it offered can be undone
    /// from it any more, so `startEnding` has its programs.
    #[wasm_bindgen(js_name = dismissNotice)]
    pub fn dismiss_notice(&mut self, seq: u32) {
        self.inner.dismiss_undo_toast(Some(u64::from(seq)));
    }

    /// Takes the terminals whose programs have to end now.
    #[wasm_bindgen(js_name = startEnding)]
    pub fn start_ending(&mut self) -> Vec<String> {
        self.inner
            .start_ending()
            .into_iter()
            .map(TerminalId::into_inner)
            .collect()
    }

    #[wasm_bindgen(js_name = endingFailed)]
    pub fn ending_failed(&mut self, terminals: Vec<String>) {
        if let Ok(ids) = terminals
            .into_iter()
            .map(TerminalId::try_from)
            .collect::<Result<Vec<_>, _>>()
        {
            self.inner.ending_failed(&ids);
        }
    }
}
