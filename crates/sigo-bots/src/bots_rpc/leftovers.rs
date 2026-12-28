//! What the owner does with a Worktree that an accepted Task left, because it holds something beyond
//! the accepted revision (ADR-0103): go on with it in a new Task, or delete it.

use std::path::Path;

use rusqlite::Connection;
use sigo_protocol::bots::v1::{DiscardKeptWorktreeRequest, LocalTask, OpenFollowUpTaskRequest};
use sigo_rpc::Trailer;
use sigo_tasks::{NewLocalTask, TaskAuthor, TaskDescription, TaskTitle};
use sigo_types::error::{DomainError, ErrorKind, codes};
use sigo_types::id::TaskId;
use uuid::Uuid;

use super::local_tasks::{attempt_id, operation_event, task_id, unusable_text};
use super::{invalid_request, trailer};
use crate::attempt_machine::{AttemptId, AttemptInput, SupervisorCommand, WorkDirectory};
use crate::attempts::{
    Attempts, AttemptsError, Discarded, KeptWorktree, discard, new_attempt_id, others_work_in,
    was_made_by_sigo,
};
use crate::local_tasks::{LocalTaskWork, of_task};

fn refused(kind: ErrorKind, code: &'static str, message: impl Into<String>) -> AttemptsError {
    AttemptsError::Task(DomainError::new(kind, code, message))
}

fn settled() -> AttemptsError {
    refused(
        ErrorKind::Conflict,
        codes::VERSION_CONFLICT,
        "Nothing is left to decide about this Worktree.",
    )
}

fn not_ours() -> AttemptsError {
    refused(
        ErrorKind::FailedPrecondition,
        codes::INVALID_REQUEST,
        "Sigo deletes only a Worktree that it made for an agent of this Task.",
    )
}

impl LocalTaskWork {
    /// Creates a Task for the same Bot and starts an agent on it in the Worktree that `request`
    /// names. Its changes count from the accepted revision, so its first Review shows what was left.
    pub(crate) async fn open_follow_up(
        &self,
        request: OpenFollowUpTaskRequest,
    ) -> Result<LocalTask, Trailer> {
        let done = task_id(request.task_id)?;
        let left = attempt_id(&request.attempt_id)?;
        let new = NewLocalTask {
            id: TaskId::try_from(Uuid::new_v4().to_string())
                .map_err(|error| trailer(AttemptsError::Task(error.into())))?,
            title: TaskTitle::try_from(request.title.as_str()).map_err(unusable_text)?,
            description: TaskDescription::try_from(request.description.as_str())
                .map_err(unusable_text)?,
            created_by: TaskAuthor::Person,
        };
        let event = operation_event(&request.operation_id)?;
        let work = self.clone();
        self.attempts
            .transaction(move |attempts, tx, now_ms| {
                if let Some(opened) = Attempts::follow_up_of(tx, &done, &left)? {
                    let (state, _) = attempts.read_in(tx, &opened)?;
                    return if state.applied.contains(&event) {
                        work.show(tx, &opened)
                    } else {
                        Err(settled())
                    };
                }
                let kept = work.kept(tx, &done, &left)?;
                let bot = LocalTaskWork::bot_of(tx, &done)?;
                work.tasks.create(tx, &new, now_ms).map_err(of_task)?;
                LocalTaskWork::take_on_in(tx, &bot, &new.id, now_ms)?;
                let attempt = new_attempt_id();
                let dispatch = AttemptInput::Supervisor(SupervisorCommand::Dispatch {
                    attempt: attempt.clone(),
                    directory: WorkDirectory::Named(kept.directory),
                });
                attempts.apply_in(tx, &new.id, event, dispatch, now_ms)?;
                if let Some(base) = &kept.base {
                    Attempts::set_baseline(tx, &attempt, base)?;
                }
                Attempts::hand_worktree_on(tx, &left, &new.id)?;
                work.show(tx, &new.id)
            })
            .await
            .map_err(trailer)
    }

    /// Deletes the Worktree that `request` names if it still holds what the owner was told about.
    pub(crate) async fn discard_kept(
        self,
        state_dir: &Path,
        request: DiscardKeptWorktreeRequest,
    ) -> Result<LocalTask, Trailer> {
        let task = task_id(request.task_id)?;
        let attempt = attempt_id(&request.attempt_id)?;
        let (work, id) = (self.clone(), task.clone());
        let state = state_dir.to_owned();
        let kept = self
            .attempts
            .snapshot(move |_, conn| {
                let kept = Attempts::kept_worktrees_in(conn, &id)?;
                if kept.iter().any(|kept| kept.attempt == attempt) {
                    return work.kept(conn, &id, &attempt).map(Some);
                }
                let result = Attempts::result_directory_in(conn, &id)?;
                if Attempts::follow_up_of(conn, &id, &attempt)?.is_some()
                    || result.is_some_and(|(holder, _)| holder == attempt)
                {
                    return Err(settled());
                }
                let (known, _) = work.attempts.read_in(conn, &id)?;
                let place = match known.attempt(&attempt) {
                    Some(_) => Attempts::launch_directory(conn, &attempt)?,
                    None => None,
                };
                // A repeated request finds it gone. Everything else is not Sigo's to delete.
                if place.is_some_and(|place| was_made_by_sigo(&state, &place) && !place.exists()) {
                    Ok(None)
                } else {
                    Err(not_ours())
                }
            })
            .await
            .map_err(trailer)?;
        if let Some(kept) = kept {
            let discarded = discard(
                &self.attempts,
                state_dir,
                &task,
                kept,
                &request.discard_token,
            );
            match discarded.await.map_err(trailer)? {
                Discarded::Yes => {}
                Discarded::Changed => {
                    return Err(trailer(refused(
                        ErrorKind::Conflict,
                        codes::VERSION_CONFLICT,
                        "Something in this Worktree changed, so nothing was deleted. Look at the \
                         changes again.",
                    )));
                }
                Discarded::No(why) => return Err(invalid_request(why)),
            }
        }
        let work = self.clone();
        let shown = self
            .attempts
            .snapshot(move |_, conn| work.show(conn, &task));
        shown.await.map_err(trailer)
    }

    /// A Worktree the owner can decide about now.
    fn kept(
        &self,
        conn: &Connection,
        task: &TaskId,
        attempt: &AttemptId,
    ) -> Result<KeptWorktree, AttemptsError> {
        let kept = Attempts::kept_worktrees_in(conn, task)?
            .into_iter()
            .find(|kept| kept.attempt == *attempt)
            .ok_or_else(settled)?;
        if others_work_in(&self.attempts, conn, task, &kept.directory)? {
            return Err(refused(
                ErrorKind::FailedPrecondition,
                codes::INVALID_REQUEST,
                "Another open Task works in this Worktree. Finish or cancel it first.",
            ));
        }
        Ok(kept)
    }
}
