use super::*;
#[test]
fn shell_store_applies_typed_intents_and_increments_revision() {
    let store = ShellStore::new();
    let initial = store.snapshot().unwrap();
    assert_eq!(initial.window_title, "Sigo");
    assert_eq!(initial.counter, 0);
    assert_eq!(initial.revision, 0);
    assert_eq!(initial.panes, Vec::<PaneSummarySnapshot>::new());

    let after_inc = store.dispatch(ShellIntent::IncrementCounter).unwrap();
    assert_eq!(after_inc.counter, 1);
    assert_eq!(after_inc.revision, 1);

    let after_label = store
        .dispatch_json(r#"{"type":"setStatusLabel","label":"Observing"}"#)
        .unwrap();
    assert_eq!(after_label.status_label, "Observing");
    assert_eq!(after_label.revision, 2);
}
#[test]
fn shell_runtime_initializes_and_tracks_tasks() {
    let runtime = ShellRuntime::new().unwrap();
    let (tx, rx) = tokio::sync::oneshot::channel();
    runtime.spawn_tracked(async move {
        let _ = tx.send(42_u32);
    });
    let value = runtime.handle().block_on(rx).unwrap();
    assert_eq!(value, 42);
    runtime.request_shutdown();
}
