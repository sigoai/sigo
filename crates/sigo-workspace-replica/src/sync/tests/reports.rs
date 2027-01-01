//! A report waits here with its files, reaches the Service once, and is kept when it is refused.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use sigo_types::delivery::{DELIVER_TASK_MUTATION, REPORT_FILES_FOLDER};

use super::*;
use crate::deliveries::TaskDeliveryState;
use crate::mutations::MutationOutcome;

const FILE: &str = "0b7f3c51-5d8e-4b7a-9a3d-3f0a6f0f8f11";

fn report() -> ReplicaMutation {
    ReplicaMutation {
        mutation_id: uuid::Uuid::new_v4().to_string().parse().unwrap(),
        mutation_type: DELIVER_TASK_MUTATION.to_owned(),
        payload: json!({
            "taskId": "task-1", "environmentId": "mac", "workId": "work-1", "summary": "Done",
            "findings": [{ "item": "It works", "finding": "met", "note": "" }], "checks": [],
            "pullRequest": null,
            "files": [{ "id": FILE, "name": "shot.png", "contentType": "image/png", "size": 5 }],
            "source": { "kind": "no_repository" }
        }),
    }
}

fn state_with_file() -> (PathBuf, PathBuf) {
    let state = std::env::temp_dir().join(format!("sigo-reports-{}", uuid::Uuid::new_v4()));
    let folder = state.join(REPORT_FILES_FOLDER);
    std::fs::create_dir_all(&folder).unwrap();
    let file = folder.join(FILE);
    std::fs::write(&file, b"bytes").unwrap();
    (state, file)
}

/// Answers each write by what `answer` makes of its number, from 0, and notes `METHOD path body`.
async fn serve(
    answer: impl Fn(usize) -> (u16, Value) + Send + 'static,
) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let noted = Arc::clone(&seen);
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let mut request = Vec::new();
            let mut buffer = [0_u8; 4096];
            let text = loop {
                let read = stream.read(&mut buffer).await.unwrap();
                request.extend_from_slice(&buffer[..read]);
                let text = String::from_utf8_lossy(&request).into_owned();
                let Some((head, body)) = text.split_once("\r\n\r\n") else {
                    continue;
                };
                let length = head.lines().find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    name.eq_ignore_ascii_case("content-length")
                        .then(|| value.trim().parse::<usize>().unwrap())
                });
                if read == 0 || body.len() >= length.unwrap_or(0) {
                    break text;
                }
            };
            let line = text.lines().next().unwrap_or_default().to_owned();
            let (status, body) = if line.contains("/recovery ") {
                (
                    200,
                    json!({"version":1,"phase":"open","recoveryGeneration":1}),
                )
            } else {
                let mut seen = noted.lock().unwrap();
                let place = seen.len();
                let mut words = line.split(' ');
                let (method, path) = (words.next().unwrap(), words.next().unwrap());
                seen.push(format!("{method} {}", path.rsplit('/').next().unwrap()));
                drop(seen);
                answer(place)
            };
            let body = body.to_string();
            let response = format!(
                "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(response.as_bytes()).await;
        }
    });
    (origin, seen)
}

async fn drain(store: &WorkspaceReplicaStore, credential: &ReplicaCredential, state: &Path) {
    let sender = run_workspace_outbox(
        store.clone(),
        credential.clone(),
        CancellationToken::new(),
        Arc::new(Notify::new()),
        ReportFiles::new(state),
        async || true,
    );
    let sent = tokio::time::timeout(Duration::from_secs(10), sender).await;
    sent.expect("the outbox empties").unwrap();
}

async fn queue(credential: &ReplicaCredential) -> (WorkspaceReplicaStore, ReplicaMutation) {
    let store = seeded_store(&credential.scope).await;
    let mutation = report();
    crate::validate_replica_mutation(&mutation).unwrap();
    let workspace = WORKSPACE_ID.parse().unwrap();
    let queued = store.enqueue(&credential.scope, &workspace, mutation.clone());
    queued.await.unwrap();
    (store, mutation)
}

#[tokio::test]
async fn a_report_goes_after_its_files_and_its_files_go_with_it() {
    let (state, file) = state_with_file();
    let mutation_id = Arc::new(Mutex::new(String::new()));
    let known = Arc::clone(&mutation_id);
    // The first upload fails, and so does the first try to send the report.
    let (origin, seen) = serve(move |place| match place {
        0 | 2 => (503, json!({})),
        1 => (
            201,
            json!({ "url": "/x", "contentType": "image/png", "filename": "shot.png" }),
        ),
        _ => {
            let id = known.lock().unwrap().clone();
            (
                200,
                json!({ "json": { "mutationId": id, "seq": 2, "result": {}, "changes": [], "deduplicated": false, "recoveryGeneration": 1 } }),
            )
        }
    })
    .await;
    let credential = credential(origin);
    let (store, mutation) = queue(&credential).await;
    *mutation_id.lock().unwrap() = mutation.mutation_id.to_string();

    let workspace = WORKSPACE_ID.parse().unwrap();
    let task = "task-1".parse().unwrap();
    let view = store
        .read_task_view(&credential.scope, &workspace, None, Some(&task))
        .await
        .unwrap()
        .unwrap();
    assert!(view.deliveries[0].queued);
    assert_eq!(view.deliveries[0].revision, 1);
    assert_eq!(
        view.task.delivery.map(|it| it.state),
        Some(TaskDeliveryState::Open)
    );

    drain(&store, &credential, &state).await;
    let put = format!("PUT {FILE}");
    assert_eq!(
        *seen.lock().unwrap(),
        [
            put.clone(),
            put,
            "POST mutate".to_owned(),
            "POST mutate".to_owned()
        ],
        "a file is not uploaded twice"
    );
    assert_eq!(
        std::fs::read_dir(file.parent().unwrap()).unwrap().count(),
        0
    );
    let outcome = store
        .outcome(&credential.scope, &workspace, &mutation.mutation_id)
        .await
        .unwrap();
    assert!(
        matches!(outcome, Some(MutationOutcome::Confirmed { .. })),
        "{outcome:?}"
    );
    std::fs::remove_dir_all(state).unwrap();
}

#[tokio::test]
async fn a_refused_report_stays_with_its_reason() {
    let (state, file) = state_with_file();
    let refusal = "This work has already ended.";
    let (origin, _) = serve(move |place| match place {
        0 => (
            201,
            json!({ "url": "/x", "contentType": "image/png", "filename": "shot.png" }),
        ),
        _ => (
            409,
            json!({ "json": { "code": "CONFLICT", "message": refusal } }),
        ),
    })
    .await;
    let credential = credential(origin);
    let (store, mutation) = queue(&credential).await;
    drain(&store, &credential, &state).await;
    let unsent = store.unsent_changes(&credential.scope).await.unwrap();
    assert_eq!(unsent.len(), 1);
    assert_eq!(unsent[0].mutation, mutation);
    assert_eq!(unsent[0].state, "refused");
    assert_eq!(unsent[0].refusal.as_deref(), Some(refusal));
    assert_eq!(store.announce_unsent(&credential.scope).await.unwrap(), 1);
    assert!(file.with_extension("uploaded").exists());
    std::fs::remove_dir_all(state).unwrap();
}

#[tokio::test]
async fn a_report_is_sent_however_long_it_waited() {
    let credential = credential("http://127.0.0.1:1".to_owned());
    let store = seeded_store(&credential.scope).await;
    let workspace = WORKSPACE_ID.parse().unwrap();
    let queue =
        |mutation| store.enqueue_with_origin(&credential.scope, &workspace, mutation, 1, Some(1));
    queue(report()).await.unwrap();
    let mut other = report();
    other.mutation_id = "0194731b-23b1-747d-b017-daf1bd95a653".parse().unwrap();
    other.mutation_type = "tasks.endWork".to_owned();
    queue(other).await.unwrap();
    let pending = store.pending_mutations(&credential.scope).await.unwrap();
    assert_eq!(pending.len(), 1, "only the other write is given up");
    assert_eq!(pending[0].mutation.mutation_type, DELIVER_TASK_MUTATION);
    assert!(
        store
            .begin_attempt(&credential.scope, &pending[0])
            .await
            .unwrap()
    );
}

#[tokio::test]
async fn a_file_that_nothing_names_goes_when_it_is_old() {
    let (state, file) = state_with_file();
    let credential = credential("http://127.0.0.1:1".to_owned());
    let (store, _) = queue(&credential).await;
    let files = ReportFiles::new(&state);
    let old = std::time::SystemTime::now() - Duration::from_hours(100 * 24);
    let handle = std::fs::File::options().write(true).open(&file).unwrap();
    handle.set_modified(old).unwrap();
    files.sweep(&store.reports().await.unwrap()).await;
    assert!(file.exists(), "its report still waits");
    files.sweep(&[]).await;
    assert!(!file.exists());
    std::fs::remove_dir_all(state).unwrap();
}
