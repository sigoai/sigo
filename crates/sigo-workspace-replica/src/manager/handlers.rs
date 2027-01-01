//! RPC handler implementations over the Workspace replica manager.

use sigo_types::delivery::DELIVER_TASK_MUTATION;
use sigo_types::id::{
    AccountId, DocumentId, EnvironmentId, TaskId, WorkspaceId, WorkspaceMutationId,
};
use std::time::{Duration, Instant};

use sigo_service_client::{GUEST_REFUSAL_MESSAGE, WorkspaceQueryInput};
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_types::secret::SecretString;
use sigo_types::sync::MutexExt;
use sigo_types::time::UnixMs;

use crate::comments::{POST_COMMENT_MUTATION, TASK_COMMENT_LENGTH_RULE};
use crate::deliveries::{TaskDelivery, TaskDeliveryDecision};
use crate::error::ReplicaError;
use crate::manager::sessions::AskService;
use crate::manager::{MUTATION_WAIT_MS, WorkspaceReplicaManager, map_read_content_error};
use crate::model::{
    CatalogSnapshot, DocumentListSnapshot, DocumentViewSnapshot, EnqueueResult,
    ProjectListSnapshot, ProjectViewSnapshot, TaskListSnapshot, TaskViewSnapshot, UnsentChange,
};
use crate::mutations::{
    CacheInfo, MutationOutcome, ReplicaMutation, TaskFilters, validate_replica_mutation,
};
use crate::types::{
    CREATE_DOCUMENT_MUTATION, GET_DOCUMENT_QUERY, TaskPriority, WorkspaceDocument,
    WorkspaceReplicaScope,
};

#[derive(Clone)]
pub(crate) struct Credential {
    pub service: String,
    pub token: SecretString,
}

pub(crate) struct WorkspaceQuery {
    pub credential: Credential,
    pub workspace_id: WorkspaceId,
}

/// A Task that an agent on this computer asks for.
pub struct WorkRequest<'a> {
    pub service: &'a str,
    pub account: &'a AccountId,
    pub workspace: &'a WorkspaceId,
    pub task: &'a TaskId,
    pub environment: &'a EnvironmentId,
    /// End the work that another agent has here first.
    pub take_over: bool,
}

/// A Task that the agent may take.
#[derive(Debug)]
pub struct TaskToWork {
    pub task: crate::TaskRow,
    pub recovery_generation: i64,
    /// The newest result, when its reviewer sent it back.
    pub sent_back: Option<TaskDelivery>,
}

impl WorkspaceReplicaManager {
    pub(crate) async fn handle_catalog(
        &self,
        cred: Credential,
    ) -> Result<CatalogSnapshot, ReplicaError> {
        let (store, credential, guard) = self
            .prepare_request(&cred.service, cred.token.expose_secret())
            .await?;
        let current = self
            .ensure_catalog_fresh(&store, &credential, &guard.key)
            .await?;
        let mut snapshot = store
            .catalog(&credential.scope)
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))?
            .ok_or_else(ReplicaError::sync_pending)?;
        snapshot.cache.current = current;
        Ok(snapshot)
    }

    pub(crate) async fn handle_select_workspace(
        &self,
        req: WorkspaceQuery,
    ) -> Result<(), ReplicaError> {
        let WorkspaceQuery {
            credential: cred,
            workspace_id,
        } = req;
        let (store, credential, guard) = self
            .prepare_request(&cred.service, cred.token.expose_secret())
            .await?;
        self.ensure_catalog_fresh(&store, &credential, &guard.key)
            .await?;
        let selected = store
            .select(&credential.scope, &workspace_id)
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        if !selected {
            return Err(ReplicaError::unavailable_workspace());
        }
        Ok(())
    }

    pub(crate) async fn handle_list_tasks(
        &self,
        req: WorkspaceQuery,
        mut filters: TaskFilters,
        priority: String,
        confirm: bool,
    ) -> Result<TaskListSnapshot, ReplicaError> {
        let WorkspaceQuery {
            credential: cred,
            workspace_id,
        } = req;
        let (store, credential, guard) = self
            .prepare_request(&cred.service, cred.token.expose_secret())
            .await?;
        let ask = if confirm {
            AskService::Always
        } else {
            AskService::UnlessLive
        };
        let current = self
            .ensure_workspace_fresh(&store, &credential, &guard.key, &workspace_id, ask)
            .await?;
        if confirm && !current {
            return Err(ReplicaError::not_confirmed());
        }
        if !priority.is_empty() {
            filters.priority = Some(
                TaskPriority::parse(&priority)
                    .ok_or_else(|| ReplicaError::usage("Invalid priority filter."))?,
            );
        }
        let read = store
            .read_task_list(&credential.scope, &workspace_id, &filters)
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        let mut snapshot = read.map_err(|err| map_read_content_error(&err))?;
        snapshot.cache.current = current;
        Ok(snapshot)
    }

    /// Bind the Task to the same Account and Service as the native caller.
    pub async fn work_task(
        &self,
        token: &str,
        request: WorkRequest<'_>,
    ) -> Result<TaskToWork, sigo_types::error::DomainError> {
        use sigo_types::error::{DomainError, ErrorKind, codes};
        let WorkRequest {
            service,
            account,
            workspace,
            task,
            environment,
            take_over,
        } = request;
        let refusal = |message: String, next: String| {
            DomainError::new(
                ErrorKind::FailedPrecondition,
                codes::INVALID_REQUEST,
                message,
            )
            .with_detail("next", next)
        };
        let (store, credential, guard) = self.prepare_request(service, token).await?;
        if credential.scope.account_id != *account || credential.scope.service != service {
            return Err(ReplicaError::account_mismatch().into());
        }
        let current = self
            .ensure_workspace_fresh(
                &store,
                &credential,
                &guard.key,
                workspace,
                AskService::Always,
            )
            .await?;
        let generation = store
            .generation(&credential.scope, workspace)
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        let view = store
            .read_task_view(&credential.scope, workspace, None, Some(task))
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))?
            .map_err(|err| map_read_content_error(&err))?;
        if view.workspace.role == sigo_service_client::WorkspaceRole::Guest {
            return Err(refusal(
                "Guests can only view this Workspace.".into(),
                "Ask a Workspace Owner to make you a Member.".into(),
            ));
        }
        let closed = match view.status.map(|s| s.category) {
            Some(crate::TaskStatusCategory::Completed) => Some("closed"),
            Some(crate::TaskStatusCategory::Canceled) => Some("canceled"),
            _ => None,
        };
        if let Some(state) = closed {
            return Err(refusal(
                format!("This Task is {state}."),
                "Reopen the Task before starting work.".into(),
            ));
        }
        if let Some(crate::TaskAssignee::Member { account_id }) = &view.task.assignee
            && account_id != account
        {
            if let Some(active) = &view.task.work {
                return Err(refusal(
                    format!(
                        "This Task is already being worked on {}.",
                        active.environment_name
                    ),
                    "Wait for that computer to finish, then try again.".into(),
                ));
            }
            let name = match ServiceOrigin::parse(service)
                .and_then(|origin| ServiceClient::with_timeout(origin, self.inner.service_deadline))
            {
                Ok(client) => client
                    .list_workspace_members(credential.bearer.expose_secret(), workspace)
                    .await
                    .ok()
                    .and_then(|members| {
                        members
                            .into_iter()
                            .find(|member| member.account_id == *account_id)
                    })
                    .map(|member| member.name)
                    .filter(|name| !name.is_empty()),
                Err(_) => None,
            }
            .unwrap_or_else(|| account_id.to_string());
            return Err(refusal(
                format!("This Task is assigned to {name}."),
                format!("Ask {name} to reassign the Task first."),
            ));
        }
        // An agent that has the Task may ask for its requirements again at any time. Everything else
        // starts work, which needs to know what holds the Task and who has it.
        let has_it = !take_over
            && view
                .task
                .work
                .as_ref()
                .is_some_and(|work| work.environment_id == *environment);
        if !has_it {
            if !current {
                return Err(ReplicaError::not_confirmed().into());
            }
            let waits_on: Vec<String> = view
                .relations
                .into_iter()
                .filter(|relation| relation.holds)
                .map(|it| it.identifier.unwrap_or_else(|| it.task_id.into_inner()))
                .collect();
            if !waits_on.is_empty() {
                return Err(refusal(
                    format!("This Task is waiting on {}.", crate::list_names(&waits_on)),
                    "Take another Task until that is delivered or accepted. If the order is wrong, a \
                     person can remove the relation."
                        .into(),
                ));
            }
        }
        if store.generation(&credential.scope, workspace).await.ok() != Some(generation) {
            return Err(ReplicaError::unavailable_workspace().into());
        }
        let sent_back = view.deliveries.into_iter().next().filter(|delivery| {
            matches!(
                delivery.decision,
                Some(TaskDeliveryDecision::ChangesRequested { .. })
            )
        });
        Ok(TaskToWork {
            task: view.task,
            recovery_generation: generation,
            sent_back,
        })
    }

    /// The Runtime hands off public work mutations only. A replay after a lost
    /// acknowledgement must reach the same scope and reuse the original ID.
    pub async fn queue_work(
        &self,
        service: &str,
        account: &AccountId,
        workspace: &WorkspaceId,
        mutation: ReplicaMutation,
        recovery_generation: i64,
        first_attempt_at: i64,
    ) -> Result<(), ReplicaError> {
        validate_replica_mutation(&mutation)
            .map_err(|_| ReplicaError::usage("Invalid Task work mutation."))?;
        if !matches!(
            mutation.mutation_type.as_str(),
            "tasks.startWork" | "tasks.endWork" | DELIVER_TASK_MUTATION
        ) {
            return Err(ReplicaError::usage("Expected a Task work mutation."));
        }
        let credential = self.work_credential(service, account).await?;
        let store = self.ensure_store().await?;
        match store
            .enqueue_with_origin(
                &credential.scope,
                workspace,
                mutation,
                recovery_generation,
                Some(first_attempt_at),
            )
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))?
        {
            EnqueueResult::Ok => {
                self.ensure_workspace_stream(&store, &credential, workspace)
                    .await;
                self.ensure_outbox(&store, &credential).await;
                Ok(())
            }
            EnqueueResult::Conflict => Err(ReplicaError::usage(
                "Mutation ID is already queued for a different write.",
            )),
            EnqueueResult::Unavailable | EnqueueResult::Guest => {
                Err(ReplicaError::unavailable_workspace())
            }
        }
    }

    async fn work_credential(
        &self,
        service: &str,
        account: &AccountId,
    ) -> Result<crate::sync::ReplicaCredential, ReplicaError> {
        let link = self
            .inner
            .account_link_port
            .active_account_link()
            .await
            .ok_or_else(ReplicaError::account_mismatch)?;
        if link.service != service || link.account_id != *account {
            return Err(ReplicaError::account_mismatch());
        }
        let key = crate::workspace_scope_key(service, account);
        let active = self
            .inner
            .state
            .lock_unpoisoned()
            .scopes
            .get(&key)
            .map(|scope| scope.credential.clone());
        let credential = match active {
            Some(credential) => credential,
            None => self.resolve_credential(service, "").await?,
        };
        if credential.scope.account_id != *account {
            return Err(ReplicaError::account_mismatch());
        }
        Ok(credential)
    }

    /// Keep the stream alive only while the Runtime has work here, including after restart.
    pub async fn check_work(
        &self,
        service: &str,
        account: &AccountId,
        workspace: &WorkspaceId,
        task: &TaskId,
        work: &WorkspaceMutationId,
    ) -> Result<crate::WorkCheck, ReplicaError> {
        let credential = self.work_credential(service, account).await?;
        let store = self.ensure_store().await?;
        self.ensure_workspace_stream(&store, &credential, workspace)
            .await;
        self.ensure_outbox(&store, &credential).await;
        store
            .check_work(&credential.scope, workspace, task, work)
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))
    }

    pub(crate) async fn handle_get_task(
        &self,
        req: WorkspaceQuery,
        number: Option<i64>,
        task_id: Result<Option<TaskId>, ReplicaError>,
    ) -> Result<TaskViewSnapshot, ReplicaError> {
        let WorkspaceQuery {
            credential: cred,
            workspace_id,
        } = req;
        let (store, credential, guard) = self
            .prepare_request(&cred.service, cred.token.expose_secret())
            .await?;
        let current = self
            .ensure_workspace_fresh(
                &store,
                &credential,
                &guard.key,
                &workspace_id,
                AskService::UnlessLive,
            )
            .await?;
        self.wait_for_whole_replica(&store, &credential, &guard.key, &workspace_id)
            .await?;
        let task_id = task_id?;
        if number.is_some() == task_id.is_some() {
            return Err(ReplicaError::usage(
                "Specify either a Task number or a Task ID.",
            ));
        }
        let read = store
            .read_task_view(&credential.scope, &workspace_id, number, task_id.as_ref())
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        let mut snapshot = read.map_err(|err| map_read_content_error(&err))?;
        snapshot.cache.current = current;
        Ok(snapshot)
    }

    pub(crate) async fn handle_list_documents(
        &self,
        req: WorkspaceQuery,
    ) -> Result<DocumentListSnapshot, ReplicaError> {
        let WorkspaceQuery {
            credential: cred,
            workspace_id,
        } = req;
        let (store, credential, guard) = self
            .prepare_request(&cred.service, cred.token.expose_secret())
            .await?;
        let current = self
            .ensure_workspace_fresh(
                &store,
                &credential,
                &guard.key,
                &workspace_id,
                AskService::UnlessLive,
            )
            .await?;
        let read = store
            .read_document_list(&credential.scope, &workspace_id)
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        let mut snapshot = read.map_err(|err| map_read_content_error(&err))?;
        snapshot.cache.current = current;
        Ok(snapshot)
    }

    pub(crate) async fn handle_get_document(
        &self,
        req: WorkspaceQuery,
        document_id: Result<DocumentId, ReplicaError>,
    ) -> Result<DocumentViewSnapshot, ReplicaError> {
        let WorkspaceQuery {
            credential: cred,
            workspace_id,
        } = req;
        let (store, credential, guard) = self
            .prepare_request(&cred.service, cred.token.expose_secret())
            .await?;
        let document_id = document_id?;
        let current = self
            .ensure_workspace_fresh(
                &store,
                &credential,
                &guard.key,
                &workspace_id,
                AskService::UnlessLive,
            )
            .await?;
        let read = store
            .read_document_view(&credential.scope, &workspace_id, &document_id)
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        let mut snapshot = read.map_err(|err| map_read_content_error(&err))?;
        snapshot.cache.current = current;
        // Replica stores metadata-only Documents (ADR-0069); fetch live content when online
        // and fall back to local metadata with empty content on offline/transient failures.
        if let Ok(origin) = ServiceOrigin::parse(&credential.scope.service)
            && let Ok(client) = ServiceClient::with_timeout(origin, self.inner.service_deadline)
            && let Ok(output) = client
                .query_workspace(
                    credential.bearer.expose_secret(),
                    &workspace_id,
                    &WorkspaceQueryInput {
                        query_type: GET_DOCUMENT_QUERY.to_owned(),
                        payload: serde_json::Value::String(document_id.to_string()),
                    },
                )
                .await
            && !output.result.is_null()
            && let Ok(live_doc) = serde_json::from_value::<WorkspaceDocument>(output.result)
        {
            snapshot.document = live_doc.with_defaults();
            snapshot.cache = CacheInfo {
                synced_at: UnixMs(self.inner.clock.now().0),
                age_ms: 0,
                current: true,
            };
        }
        Ok(snapshot)
    }

    pub(crate) async fn handle_list_projects(
        &self,
        req: WorkspaceQuery,
    ) -> Result<ProjectListSnapshot, ReplicaError> {
        let WorkspaceQuery {
            credential: cred,
            workspace_id,
        } = req;
        let (store, credential, guard) = self
            .prepare_request(&cred.service, cred.token.expose_secret())
            .await?;
        let current = self
            .ensure_workspace_fresh(
                &store,
                &credential,
                &guard.key,
                &workspace_id,
                AskService::UnlessLive,
            )
            .await?;
        let read = store
            .read_project_list(&credential.scope, &workspace_id)
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        let mut snapshot = read.map_err(|err| map_read_content_error(&err))?;
        snapshot.cache.current = current;
        Ok(snapshot)
    }

    pub(crate) async fn handle_get_project(
        &self,
        req: WorkspaceQuery,
        reference: String,
    ) -> Result<ProjectViewSnapshot, ReplicaError> {
        let WorkspaceQuery {
            credential: cred,
            workspace_id,
        } = req;
        let (store, credential, guard) = self
            .prepare_request(&cred.service, cred.token.expose_secret())
            .await?;
        let reference = reference.trim();
        if reference.is_empty() || reference.chars().count() > 256 {
            return Err(ReplicaError::usage(
                "Enter a Project name, ID, or short reference.",
            ));
        }
        let current = self
            .ensure_workspace_fresh(
                &store,
                &credential,
                &guard.key,
                &workspace_id,
                AskService::UnlessLive,
            )
            .await?;
        let read = store
            .read_project_view(&credential.scope, &workspace_id, reference)
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        let mut snapshot = read.map_err(|err| map_read_content_error(&err))?;
        snapshot.cache.current = current;
        Ok(snapshot)
    }

    pub(crate) async fn handle_mutate(
        &self,
        req: WorkspaceQuery,
        mutation: Result<ReplicaMutation, ReplicaError>,
        wait: bool,
        generation: i64,
    ) -> Result<Option<serde_json::Value>, ReplicaError> {
        let WorkspaceQuery {
            credential: cred,
            workspace_id,
        } = req;
        let (store, credential, guard) = self
            .prepare_request(&cred.service, cred.token.expose_secret())
            .await?;
        let mutation = mutation?;
        let mutation_id = mutation.mutation_id.clone();
        if matches!(
            mutation.mutation_type.as_str(),
            "tasks.startWork" | "tasks.endWork" | DELIVER_TASK_MUTATION
        ) {
            return Err(ReplicaError::usage(
                "Start work from the agent terminal and end it with its report command.",
            ));
        }
        validate_replica_mutation(&mutation).map_err(|error| {
            if mutation.mutation_type == CREATE_DOCUMENT_MUTATION {
                ReplicaError::usage("A Document title must contain 1 to 256 characters.")
            } else if mutation.mutation_type.starts_with("projects.") {
                ReplicaError::usage("Check the Project name and metadata.")
            } else if mutation.mutation_type == POST_COMMENT_MUTATION {
                ReplicaError::usage(TASK_COMMENT_LENGTH_RULE)
            } else {
                ReplicaError::usage(format!("Invalid Task fields: {error}."))
            }
        })?;

        if let Some(mismatch) = self.contract_mismatch(&credential.scope.service) {
            return Err(mismatch.into());
        }
        let review = store
            .review_in_the_way(&credential.scope, &workspace_id, &mutation)
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        if let Some(revision) = review {
            return Err(ReplicaError::usage(format!(
                "r{revision} of this Task waits for a review. A person accepts it on the page of the Task."
            )));
        }
        // A submitted write survives RPC cancellation. Keep its scope and wake the
        // sender in the same tracked task, even if the caller no longer awaits its reply.
        let manager = self.clone();
        if generation <= 0 {
            return Err(crate::error::SyncContractMismatch {
                required_version: Some(sigo_service_client::WORKSPACE_SYNC_CONTRACT_VERSION),
            }
            .into());
        }
        let write_store = store.clone();
        let writer = credential.clone();
        let workspace = workspace_id.clone();
        let (mut outbox_cancel, _guard) = self
            .inner
            .tasks
            .spawn(async move {
                match write_store
                    .enqueue_with_origin(&writer.scope, &workspace, mutation, generation, None)
                    .await
                    .map_err(|err| ReplicaError::failed(err.to_string()))?
                {
                    EnqueueResult::Ok => {}
                    EnqueueResult::Guest => {
                        return Err(ReplicaError::usage(GUEST_REFUSAL_MESSAGE));
                    }
                    EnqueueResult::Unavailable => return Err(ReplicaError::unavailable_workspace()),
                    EnqueueResult::Conflict => {
                        return Err(ReplicaError::usage(
                            "Mutation ID is already queued for a different write.",
                        ));
                    }
                }

                let outbox = manager.ensure_outbox(&write_store, &writer).await;
                Ok::<_, ReplicaError>((outbox, guard))
            })
            .await
            .map_err(|_| {
                ReplicaError::failed(
                    "The Workspace write was interrupted. Check current data before retrying.",
                )
            })??;
        let shutdown = self.inner.shutdown.clone();

        if wait {
            let deadline = Instant::now() + Duration::from_millis(MUTATION_WAIT_MS);
            loop {
                let outcome = store
                    .outcome(&credential.scope, &workspace_id, &mutation_id)
                    .await
                    .map_err(|err| ReplicaError::failed(err.to_string()))?;
                match outcome {
                    Some(MutationOutcome::Confirmed { result, .. }) => {
                        self.ensure_workspace_stream(&store, &credential, &workspace_id)
                            .await;
                        return Ok(Some(result));
                    }
                    Some(MutationOutcome::Rejected { code, message }) => {
                        if code == "sign_in_required" {
                            return Err(ReplicaError::sign_in_required());
                        }
                        let msg = if matches!(code.as_str(), "unconfirmed" | "paused") {
                            "Delivery paused. Use sigo workspace unsent and check current data before retrying.".to_owned()
                        } else {
                            message.unwrap_or_else(|| {
                                "The Service rejected the Workspace write. Check the inputs and current data.".to_owned()
                            })
                        };
                        return Err(if code == "usage" {
                            ReplicaError::usage(msg)
                        } else {
                            ReplicaError::failed(msg)
                        });
                    }
                    None => return Err(ReplicaError::unavailable_workspace()),
                    Some(MutationOutcome::Pending) => {}
                }
                if shutdown.is_cancelled() {
                    return Err(ReplicaError::sign_in_required());
                }
                if outbox_cancel
                    .as_ref()
                    .is_some_and(|wait| wait.cancel.is_cancelled())
                {
                    return Err(ReplicaError::sign_in_required());
                }
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break;
                }
                let step = remaining.min(Duration::from_millis(50));
                let mut outbox_finished = false;
                tokio::select! {
                    () = tokio::time::sleep(step) => {}
                    () = shutdown.cancelled() => return Err(ReplicaError::sign_in_required()),
                    () = async {
                        if let Some(wait) = &mut outbox_cancel {
                            tokio::select! {
                                biased;
                                () = wait.cancel.cancelled() => {}
                                _ = wait.finished.changed() => {}
                            }
                        } else {
                            std::future::pending::<()>().await;
                        }
                    } => {
                        if outbox_cancel.as_ref().is_some_and(|wait| wait.cancel.is_cancelled()) {
                            return Err(ReplicaError::sign_in_required());
                        }
                        outbox_finished = true;
                    }
                }
                if outbox_finished {
                    outbox_cancel = None;
                    if let Some(mismatch) = self.contract_mismatch(&credential.scope.service) {
                        // Keep the request available for review, outside automatic delivery.
                        store
                            .pause_pending(&credential.scope, &workspace_id, &mutation_id)
                            .await
                            .map_err(|err| ReplicaError::failed(err.to_string()))?;
                        return Err(mismatch.into());
                    }
                }
            }
        }

        if shutdown.is_cancelled()
            || outbox_cancel
                .as_ref()
                .is_some_and(|wait| wait.cancel.is_cancelled())
        {
            return Err(ReplicaError::sign_in_required());
        }
        Ok(None)
    }

    /// Reads what is on this computer. Neither needs the Service to be reachable.
    pub(crate) async fn handle_list_unsent(
        &self,
        cred: Credential,
    ) -> Result<Vec<UnsentChange>, ReplicaError> {
        let (store, credential, guard) = self
            .prepare_request(&cred.service, cred.token.expose_secret())
            .await?;
        self.ensure_catalog_fresh(&store, &credential, &guard.key)
            .await?;
        store
            .unsent_changes(&credential.scope)
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))
    }

    pub(crate) async fn handle_discard_unsent(
        &self,
        cred: Credential,
        mutation_ids: Vec<WorkspaceMutationId>,
    ) -> Result<(), ReplicaError> {
        let (store, credential, _guard) = self
            .prepare_request(&cred.service, cred.token.expose_secret())
            .await?;
        store
            .discard_unsent(&credential.scope, mutation_ids)
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))
    }

    pub(crate) async fn handle_announce_unsent(
        &self,
        cred: Credential,
    ) -> Result<i64, ReplicaError> {
        let (store, credential, _guard) = self
            .prepare_request(&cred.service, cred.token.expose_secret())
            .await?;
        store
            .announce_unsent(&credential.scope)
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))
    }

    pub(crate) async fn handle_forget(
        &self,
        scope: WorkspaceReplicaScope,
    ) -> Result<(), ReplicaError> {
        let db_exists = self
            .inner
            .state_dir
            .join(crate::types::REPLICA_DATABASE_FILE)
            .exists();
        if db_exists {
            let store = self.ensure_store().await?;
            self.forget_scope(&store, &scope).await;
        } else {
            // Still fence any in-memory tokens/generations even if DB wasn't created yet.
            let key = scope.scope_key();
            let mut guard = self.inner.state.lock_unpoisoned();
            let next_gen = guard.generations.get(&key).copied().unwrap_or(0) + 1;
            guard.generations.insert(key.clone(), next_gen);
            guard.tokens.retain(|_, v| v.scope_key != key);
        }
        Ok(())
    }
}
