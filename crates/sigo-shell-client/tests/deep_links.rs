//! What a `sigo://` link does to the layout in front.
use serde_json::json;
use sigo_layout_client::{
    LayoutClient, LayoutClientConfig, LayoutClientError, LayoutEditResult, LayoutIntent,
    LayoutReadResult, LayoutTopicCursor, LayoutTransportPort, LayoutWatchFrame,
    LayoutWatchStreamPort, VersionedLayoutDocument,
};
use sigo_shell_client::deep_link::{Navigation, parse_workbench_deep_link};
use sigo_shell_client::workbench::Workbench;
use sigo_terminal_client::{
    ClipboardPayload, InteractionError, SecureInputState, TerminalInteractionController,
    TerminalInteractionPort,
};
use sigo_types::BoxFuture;
use sigo_types::id::CoreId;
use std::collections::BTreeMap;
use std::sync::Arc;

struct Server;
struct Silent;
impl LayoutWatchStreamPort for Silent {
    fn next_frame(&mut self) -> BoxFuture<'_, Result<Option<LayoutWatchFrame>, LayoutClientError>> {
        Box::pin(std::future::pending())
    }
    fn cancel(&self) {}
}
impl LayoutTransportPort for Server {
    fn read_layout<'a>(
        &'a self,
        _: &'a CoreId,
    ) -> BoxFuture<'a, Result<LayoutReadResult, LayoutClientError>> {
        let space = |n: u8| {
            json!({"id": format!("sp-{n}"), "name": format!("Space {n}"), "folder": "/tmp", "tabs": [
            {"id": format!("tb-{n}"), "name": "Main", "root": {"id": format!("row-{n}"), "type": "row", "children": [
                {"id": format!("p-{n}"), "type": "block", "content": {"terminal": format!("t{n}")}}]}}]})
        };
        let document =
            VersionedLayoutDocument::from_value(1, Some(json!({"spaces": [space(1), space(2)]})))
                .unwrap();
        Box::pin(async move {
            Ok(LayoutReadResult {
                verified_create_placement: None,
                document,
                places: BTreeMap::new(),
                home: None,
                pending_repositories: Vec::new(),
                repositories: BTreeMap::new(),
            })
        })
    }
    fn edit_layout<'a>(
        &'a self,
        _: &'a CoreId,
        _: u64,
        _: LayoutIntent,
    ) -> BoxFuture<'a, Result<LayoutEditResult, LayoutClientError>> {
        unreachable!()
    }
    fn watch_layout(
        &self,
        _: Vec<CoreId>,
        _: Option<LayoutTopicCursor>,
    ) -> BoxFuture<'_, Result<Box<dyn LayoutWatchStreamPort>, LayoutClientError>> {
        Box::pin(async { Ok::<Box<dyn LayoutWatchStreamPort>, _>(Box::new(Silent)) })
    }
}
struct Port;
impl TerminalInteractionPort for Port {
    fn read_clipboard(&self) -> ClipboardPayload {
        ClipboardPayload::Empty
    }
    fn write_clipboard_text(&self, _: &str) -> bool {
        false
    }
    fn open_external(&self, _: &str) -> Result<(), InteractionError> {
        Ok(())
    }
    fn secure_input(&self, _: bool) -> SecureInputState {
        SecureInputState::from_os(false, false)
    }
}

async fn space_after(link: &str) -> String {
    let core = CoreId::from_static("core");
    let client =
        LayoutClient::connect_with_transport(core, Arc::new(Server), LayoutClientConfig::default())
            .await
            .unwrap();
    client.select_space(&"sp-1".parse().unwrap());
    let terminal = TerminalInteractionController::new(None, Arc::new(Port), true);
    let workbench = Workbench::new("/nonexistent".into(), terminal, true, |_| false);
    let Navigation::Local(intent) = parse_workbench_deep_link(link).unwrap().navigation(None)
    else {
        panic!("expected a local target");
    };
    assert!(intent.apply_connected(&client, &workbench).await.is_ok());
    let id = client.snapshot().active_space_id.unwrap().to_string();
    client.shutdown().await;
    id
}

#[tokio::test]
async fn a_link_opens_its_space_also_when_its_tab_was_closed() {
    for query in ["", "?tab=tb-2", "?tab=closed", "?tab=tb-1"] {
        let link = format!("sigo://workbench/computers/e/spaces/core/sp-2{query}");
        assert_eq!(space_after(&link).await, "sp-2", "{link}");
    }
}
