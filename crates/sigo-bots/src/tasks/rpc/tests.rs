use std::path::PathBuf;
use std::sync::Arc;

use sigo_protocol::bots::v1::{
    BotAvatar, BotGuardrailRule, CorrectDelegatedAnswerRequest, CreateBotRequest,
    CreateBotTaskRequest, UpdateBotPolicyRequest, UpdateBotTaskRequest,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_types::error::codes;
use sigo_types::id::BotId;
use tokio_util::{sync::CancellationToken, task::TaskTracker};

use crate::config::{ActivityLease, ActivityPort, Config, NoSavedCore};
use crate::{BotTask, BotsServiceState, BotsStore};

struct NoActivity;

impl ActivityPort for NoActivity {
    fn acquire_lease(&self) -> ActivityLease {
        Box::new(())
    }
}

struct Fixture {
    state: BotsServiceState,
    dir: PathBuf,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.state.shutdown();
        self.state.close();
        std::fs::remove_dir_all(&self.dir).unwrap();
    }
}

async fn open() -> Fixture {
    let dir = std::env::temp_dir().join(format!("sigo-tasks-{}", uuid::Uuid::new_v4()));
    let store = BotsStore::open_in_state_dir(&dir).unwrap();
    let state = BotsServiceState::open(Config::new(
        &dir,
        "env-1".parse().unwrap(),
        None,
        store,
        Arc::new(NoActivity),
        CancellationToken::new(),
        CancellationToken::new(),
        TaskTracker::new(),
        Arc::new(NoSavedCore),
    ))
    .await
    .unwrap();
    Fixture { state, dir }
}

#[tokio::test]
async fn task_requests_preserve_validation_and_ownership_errors() {
    let fixture = open().await;
    let tasks = &fixture.state.tasks;
    let invalid = tasks
        .create_task(CreateBotTaskRequest {
            bot_id: "bot-1".to_owned(),
            title: "  ".to_owned(),
            ..Default::default()
        })
        .await
        .unwrap_err();
    assert_eq!(
        invalid,
        Trailer::error(
            StatusCode::InvalidArgument,
            codes::INVALID_REQUEST,
            "Invalid CreateBotTaskRequest."
        )
    );
    let missing = tasks
        .update_task(UpdateBotTaskRequest {
            bot_id: "bot-1".to_owned(),
            task_id: "task-1".to_owned(),
            action: "set_status".to_owned(),
            status: "invalid".to_owned(),
            ..Default::default()
        })
        .await
        .unwrap_err();
    assert_eq!(
        missing,
        Trailer::error(
            StatusCode::NotFound,
            codes::TASK_NOT_FOUND,
            "Bot task not found."
        )
    );
}

#[tokio::test]
async fn planned_task_round_trips_through_list_update_and_inbox() {
    let fixture = open().await;
    let state = &fixture.state;
    let bot = state
        .create_bot(CreateBotRequest {
            name: "Iris".to_owned(),
            preset: "blank".to_owned(),
            avatar: Some(BotAvatar { seed: 1, tone: 1 }),
            responsibility: "Review changes".to_owned(),
            runtime: "local".to_owned(),
            agent_driver: "claude-code".to_owned(),
            imports: None,
        })
        .await
        .unwrap()
        .bot
        .unwrap();
    let bot_id: BotId = bot.id.parse().unwrap();
    let created = state
        .tasks
        .create_task(CreateBotTaskRequest {
            bot_id: bot.id.clone(),
            title: "  Fix Safari  ".to_owned(),
            acceptance_criteria: vec!["  Click works  ".to_owned()],
            has_start_session: true,
            start_session: false,
            ..Default::default()
        })
        .await
        .unwrap();
    let task: BotTask = serde_json::from_str(&created.task_json).unwrap();
    assert_eq!(task.title, "Fix Safari");
    assert_eq!(task.source, "conversation");
    assert_eq!(task.status, "planned");
    assert!(created.task_json.contains(
        r#""acceptanceCriteria":[{"id":"ac_1","text":"Click works","status":"pending"}]"#
    ));
    let listed = state.tasks.list_tasks(&bot_id).await.unwrap();
    assert_eq!(listed.tasks_json, [created.task_json]);

    let mut update = UpdateBotTaskRequest {
        bot_id: bot.id,
        task_id: task.id.to_string(),
        action: "set_status".to_owned(),
        status: "done".to_owned(),
        has_criteria: true,
        criteria_json: vec!["{".to_owned()],
    };
    let foreign = state
        .tasks
        .update_task(UpdateBotTaskRequest {
            bot_id: "bot-other".to_owned(),
            ..update.clone()
        })
        .await
        .unwrap_err();
    assert_eq!(
        foreign,
        Trailer::error(
            StatusCode::NotFound,
            codes::TASK_NOT_FOUND,
            "Bot task not found."
        )
    );
    let invalid = state.tasks.update_task(update.clone()).await.unwrap_err();
    assert_eq!(
        invalid,
        Trailer::error(
            StatusCode::InvalidArgument,
            codes::INVALID_REQUEST,
            "Invalid task criterion JSON."
        )
    );
    update.has_criteria = false;
    let updated = state.tasks.update_task(update).await.unwrap();
    let task: BotTask = serde_json::from_str(&updated.task_json).unwrap();
    assert_eq!(task.status, "done");
    assert!(!task.read);
    assert_eq!(
        task.acceptance_criteria.first().unwrap().id.as_str(),
        "ac_1"
    );

    let inbox = state.tasks.get_inbox().await.unwrap();
    let entry: serde_json::Value =
        serde_json::from_str(inbox.entries_json.first().unwrap()).unwrap();
    assert_eq!(entry.get("taskId").unwrap(), task.id.as_str());
    assert_eq!(entry.get("inboxGroup").unwrap(), "done");
}

#[tokio::test]
async fn tool_keeps_the_store_source_and_rpc_preserves_the_internal_error() {
    use sigo_store::StoreError;
    use std::error::Error;

    let fixture = open().await;
    fixture.state.close();
    let tasks = &fixture.state.tasks;
    let bot_id = "bot-1".parse().unwrap();
    let rejected = tasks
        .create_task_from_tool(&bot_id, "Review", vec![], None)
        .await
        .unwrap_err();
    assert_eq!(rejected.to_string(), "store writer thread has closed");
    let source = rejected.source().unwrap().source().unwrap();
    assert!(matches!(
        source.downcast_ref::<StoreError>(),
        Some(StoreError::WriterClosed)
    ));
    let failure = tasks
        .create_task(CreateBotTaskRequest {
            bot_id: bot_id.to_string(),
            title: "Review".to_owned(),
            ..Default::default()
        })
        .await
        .unwrap_err();
    assert_eq!(
        failure,
        Trailer::error(StatusCode::Internal, "", "store writer thread has closed")
    );
}

#[tokio::test]
async fn policy_and_delegation_errors_preserve_their_wire_messages() {
    let fixture = open().await;
    let tasks = &fixture.state.tasks;
    let policy = tasks
        .update_policy(&UpdateBotPolicyRequest {
            bot_id: "bot-1".to_owned(),
            has_guardrails: true,
            guardrails: vec![BotGuardrailRule::default()],
            ..Default::default()
        })
        .await
        .unwrap_err();
    assert_eq!(
        policy,
        Trailer::error(
            StatusCode::InvalidArgument,
            codes::INVALID_REQUEST,
            "Invalid guardrail ID."
        )
    );
    let answer = tasks
        .correct_delegated_answer(CorrectDelegatedAnswerRequest {
            bot_id: "bot-1".to_owned(),
            delegated_answer_id: "answer-1".to_owned(),
            correction: "Try again".to_owned(),
        })
        .await
        .unwrap_err();
    assert_eq!(
        answer,
        Trailer::error(
            StatusCode::NotFound,
            codes::DELEGATED_ANSWER_NOT_FOUND,
            "Delegated answer not found."
        )
    );
}
