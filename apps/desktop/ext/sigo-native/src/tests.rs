use super::*;
#[test]
fn shell_store_publishes_only_changed_slices() {
    let store = ShellStore::new();
    let mut window = store.subscribe_window();
    let panes = store.subscribe_panes();
    let connection = store.subscribe_connection();
    let terminal = store.subscribe_terminal();
    let initial = store.snapshot().unwrap();
    assert_eq!(initial.window.window_title, "Sigo");
    assert_eq!(initial.window.counter, 0);
    assert_eq!(initial.panes.len(), 0);
    let after_inc = store.dispatch(ShellIntent::IncrementCounter).unwrap();
    assert_eq!(after_inc.window.counter, 1);
    assert_eq!(*window.borrow_and_update(), after_inc.window);

    let after_label = store
        .dispatch_json(r#"{"type":"setStatusLabel","label":"Observing"}"#)
        .unwrap();
    assert_eq!(after_label.window.status_label, "Observing");
    assert!(window.has_changed().unwrap());
    window.borrow_and_update();
    store
        .dispatch_json(r#"{"type":"setStatusLabel","label":"Observing"}"#)
        .unwrap();
    assert!(!window.has_changed().unwrap());
    assert!(!connection.has_changed().unwrap());
    assert!(!panes.has_changed().unwrap());
    assert!(!terminal.has_changed().unwrap());
    store
        .update_workbench(|shell| shell.terminal.terminal_font_size_px += 1)
        .unwrap();
    assert!(terminal.has_changed().unwrap());
    assert!(!panes.has_changed().unwrap());
    assert!(!window.has_changed().unwrap());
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
