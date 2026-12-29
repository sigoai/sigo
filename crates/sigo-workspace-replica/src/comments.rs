//! Task comments (ADR-0112): a thread belongs to a Task, and a comment belongs to a thread.

use std::cmp::Ordering;
use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sigo_types::id::{AccountId, TaskCommentId, TaskId};

use crate::mutations::{OutboxEntry, ReplicaValidationError};

pub const COMMENT_THREADS_COLLECTION: &str = "comment_threads";
pub const COMMENTS_COLLECTION: &str = "comments";
pub const POST_COMMENT_MUTATION: &str = "comments.post";

/// The longest comment the Service keeps, in UTF-16 code units as `@sigo/tasks` counts them.
pub const MAX_TASK_COMMENT_LENGTH: usize = 65_536;

/// Tells people about [`MAX_TASK_COMMENT_LENGTH`].
pub const TASK_COMMENT_LENGTH_RULE: &str = "A comment must contain 1 to 65,536 characters.";

// Sync v5 names the subject. CLI JSON continues to present the Task id.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum CommentSubject {
    Task { id: TaskId },
}

fn task_subject<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<TaskId, D::Error> {
    let CommentSubject::Task { id } = CommentSubject::deserialize(deserializer)?;
    Ok(id)
}

/// Its id is the id of the comment that opens it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskCommentThread {
    pub id: TaskCommentId,
    #[serde(rename(deserialize = "subject"), deserialize_with = "task_subject")]
    pub task_id: TaskId,
    /// `None` while the thread is open.
    pub resolution: Option<TaskCommentThreadResolution>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskCommentThreadResolution {
    pub resolved_by: AccountId,
    pub resolved_by_name: Option<String>,
    pub resolved_at: i64,
    /// The comment of this thread that settled it.
    pub conclusion_id: Option<TaskCommentId>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskComment {
    pub id: TaskCommentId,
    /// The Task of its thread.
    #[serde(rename(deserialize = "subject"), deserialize_with = "task_subject")]
    pub task_id: TaskId,
    pub thread_id: TaskCommentId,
    /// Markdown. `None` when the comment is deleted.
    pub body: Option<String>,
    pub author_id: AccountId,
    /// The author's name when they wrote it. `None` when no record of it exists.
    pub author_name: Option<String>,
    /// The coding agent that wrote it for the author. Shown only: it never grants a right.
    pub via: Option<String>,
    pub created_at: i64,
    pub edited_at: Option<i64>,
    pub deleted_at: Option<i64>,
}

/// A thread with its comments: the one that opens it, then its replies by time.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskCommentThreadView {
    #[serde(flatten)]
    pub thread: TaskCommentThread,
    pub comments: Vec<TaskComment>,
}

impl TaskCommentThreadView {
    fn started_by(comment: TaskComment) -> Self {
        Self {
            thread: TaskCommentThread {
                id: comment.thread_id.clone(),
                task_id: comment.task_id.clone(),
                resolution: None,
            },
            comments: vec![comment],
        }
    }

    fn insert(&mut self, comment: TaskComment) {
        match self
            .comments
            .iter_mut()
            .find(|known| known.id == comment.id)
        {
            Some(known) => *known = comment,
            None => self.comments.push(comment),
        }
    }

    fn started_at(&self) -> i64 {
        self.comments.first().map_or(0, |first| first.created_at)
    }
}

fn compare_in_thread(a: &TaskComment, b: &TaskComment) -> Ordering {
    let opens = |comment: &TaskComment| comment.id == comment.thread_id;
    opens(b)
        .cmp(&opens(a))
        .then_with(|| a.created_at.cmp(&b.created_at))
        .then_with(|| a.id.as_str().cmp(b.id.as_str()))
}

fn sort_threads(threads: &mut [TaskCommentThreadView]) {
    for view in &mut *threads {
        view.comments.sort_by(compare_in_thread);
    }
    threads.sort_by(|a, b| {
        a.started_at()
            .cmp(&b.started_at())
            .then_with(|| a.thread.id.as_str().cmp(b.thread.id.as_str()))
    });
}

/// Joins the threads of a Task with their comments, in the order they are read.
pub fn group_task_comment_threads(
    threads: Vec<TaskCommentThread>,
    comments: Vec<TaskComment>,
) -> Vec<TaskCommentThreadView> {
    let mut by_thread: HashMap<TaskCommentId, Vec<TaskComment>> = HashMap::new();
    for comment in comments {
        by_thread
            .entry(comment.thread_id.clone())
            .or_default()
            .push(comment);
    }
    let mut views: Vec<TaskCommentThreadView> = threads
        .into_iter()
        .filter_map(|thread| {
            let comments = by_thread.remove(&thread.id)?;
            Some(TaskCommentThreadView { thread, comments })
        })
        .collect();
    sort_threads(&mut views);
    views
}

/// Adds the comments that this Computer posted and the replica does not hold yet.
pub fn optimistic_task_comment_threads(
    mut threads: Vec<TaskCommentThreadView>,
    entries: &[OutboxEntry],
    task_id: &TaskId,
    account_id: &AccountId,
) -> Vec<TaskCommentThreadView> {
    let mut changed = false;
    for entry in entries {
        if entry.mutation.mutation_type != POST_COMMENT_MUTATION {
            continue;
        }
        let Some(comment) = posted_comment(entry, task_id, account_id) else {
            continue;
        };
        let starts = comment.id == comment.thread_id;
        if let Some(view) = threads
            .iter_mut()
            .find(|view| view.thread.id == comment.thread_id)
        {
            if !starts {
                // The Service opens a resolved thread again with the reply.
                view.thread.resolution = None;
            }
            view.insert(comment);
        } else if starts
            && entry
                .mutation
                .payload
                .get("subject")
                .and_then(|subject| text(subject, "id"))
                == Some(task_id.as_str())
        {
            threads.push(TaskCommentThreadView::started_by(comment));
        } else {
            continue;
        }
        changed = true;
    }
    if changed {
        sort_threads(&mut threads);
    }
    threads
}

fn text<'a>(payload: &'a Value, key: &str) -> Option<&'a str> {
    payload.get(key).and_then(Value::as_str)
}

/// `task_id` is the Task that is read. A reply does not name its own.
fn posted_comment(
    entry: &OutboxEntry,
    task_id: &TaskId,
    account_id: &AccountId,
) -> Option<TaskComment> {
    if let Some(confirmed) = entry
        .result
        .as_ref()
        .and_then(|result| result.get("comment"))
        .and_then(|comment| TaskComment::deserialize(comment).ok())
    {
        return Some(confirmed);
    }
    let payload = &entry.mutation.payload;
    let id: TaskCommentId = text(payload, "id")?.parse().ok()?;
    let thread_id = match text(payload, "threadId") {
        Some(thread_id) => thread_id.parse().ok()?,
        None => id.clone(),
    };
    Some(TaskComment {
        id,
        task_id: task_id.clone(),
        thread_id,
        body: Some(text(payload, "body")?.trim().to_owned()),
        author_id: account_id.clone(),
        author_name: None,
        via: text(payload, "via").map(ToOwned::to_owned),
        created_at: entry.queued_at,
        edited_at: None,
        deleted_at: None,
    })
}

/// The longest agent name of a comment, as `TASK_WRITE_VIA_LIMIT` of `@sigo/tasks` counts it.
const MAX_AGENT_NAME_LENGTH: usize = 100;

/// Whether the Service accepts `name` as the agent of a comment. One that it does not is left out,
/// because the name must never keep a comment from being posted.
pub(crate) fn is_agent_name(name: &str) -> bool {
    !name.trim().is_empty()
        && name.encode_utf16().count() <= MAX_AGENT_NAME_LENGTH
        && !name
            .chars()
            .any(|char| char.is_control() || matches!(char, '\u{2028}' | '\u{2029}'))
}

/// Checks a `comments.post` payload as the Service does, so a queued one is never refused for
/// its shape.
pub(crate) fn validate_post_comment(
    payload: &Map<String, Value>,
) -> Result<(), ReplicaValidationError> {
    let id = |key: &'static str| match payload.get(key).map(Value::as_str) {
        None => Ok(false),
        Some(Some(id)) if (1..=64).contains(&id.len()) => Ok(true),
        Some(_) => Err(ReplicaValidationError::Invalid(key)),
    };
    if let Some(unexpected) = payload
        .keys()
        .find(|key| !matches!(key.as_str(), "id" | "subject" | "threadId" | "body" | "via"))
    {
        return Err(ReplicaValidationError::UnexpectedField(unexpected.clone()));
    }
    if !id("id")? {
        return Err(ReplicaValidationError::Missing("id"));
    }
    if let Some(subject) = payload.get("subject") {
        let task_id =
            task_subject(subject).map_err(|_| ReplicaValidationError::Invalid("subject"))?;
        if !(1..=64).contains(&task_id.as_str().len()) {
            return Err(ReplicaValidationError::Invalid("subject"));
        }
    }
    if payload.contains_key("subject") == id("threadId")? {
        return Err(ReplicaValidationError::Rule(
            "a comment starts a thread on a Task or replies to one",
        ));
    }
    let body = payload
        .get("body")
        .and_then(Value::as_str)
        .map(str::trim)
        .ok_or(ReplicaValidationError::Missing("body"))?;
    if body.is_empty() || body.encode_utf16().count() > MAX_TASK_COMMENT_LENGTH {
        return Err(ReplicaValidationError::Rule(TASK_COMMENT_LENGTH_RULE));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn valid(payload: &Value) -> bool {
        validate_post_comment(payload.as_object().unwrap()).is_ok()
    }

    #[test]
    fn a_comment_has_exactly_one_place_and_a_bounded_text() {
        assert!(valid(
            &json!({ "id": "c", "subject":{"kind":"task","id":"t"}, "body": "Hi" })
        ));
        assert!(valid(&json!({ "id": "c", "threadId": "a", "body": "Hi" })));
        assert!(!valid(&json!({ "id": "c", "body": "Hi" })));
        assert!(!valid(
            &json!({ "id": "c", "subject":{"kind":"task","id":"t"}, "threadId": "a", "body": "Hi" })
        ));
        assert!(!valid(
            &json!({ "id": "c", "subject":{"kind":"task","id":"t"}, "body": " \n" })
        ));
        // The Service counts an emoji as two characters.
        let at_limit = "\u{1f600}".repeat(MAX_TASK_COMMENT_LENGTH / 2);
        assert!(valid(
            &json!({ "id": "c", "subject":{"kind":"task","id":"t"}, "body": at_limit })
        ));
        let over = format!("{at_limit}x");
        assert!(!valid(
            &json!({ "id": "c", "subject":{"kind":"task","id":"t"}, "body": over })
        ));
    }
}
