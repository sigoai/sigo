//! Task discussion display and reply targets.

use std::fmt::Write as _;

use sigo_workspace_replica::{TaskComment, TaskCommentThreadView};

use crate::local_state::format_iso_utc_ms;
use crate::workspace::sanitize_display;

/// Prints a thread with its replies under it. The id in its first line is what `--thread` takes.
pub(super) fn comment_thread_text(view: &TaskCommentThreadView) -> String {
    let mut text = format!("\nThread {}", view.thread.id);
    if let Some(resolution) = &view.thread.resolution {
        let name = resolution
            .resolved_by_name
            .as_deref()
            .unwrap_or(resolution.resolved_by.as_str());
        let _ = write!(text, " (resolved by {})", sanitize_display(name));
    }
    for comment in &view.comments {
        let is_reply = comment.id != comment.thread_id;
        let indent = if is_reply { "    " } else { "  " };
        let _ = write!(text, "\n{indent}{}", comment_byline(comment));
        match &comment.body {
            None => {
                let _ = write!(text, "\n{indent}Comment deleted");
            }
            Some(body) => {
                for line in body.split('\n') {
                    let _ = write!(text, "\n{indent}{}", sanitize_display(line));
                }
            }
        }
    }
    text
}

fn comment_byline(comment: &TaskComment) -> String {
    let author = comment
        .author_name
        .as_deref()
        .unwrap_or(comment.author_id.as_str());
    let mut line = sanitize_display(author);
    if let Some(via) = &comment.via {
        let _ = write!(line, " via {}", sanitize_display(via));
    }
    let _ = write!(line, ", {}", format_iso_utc_ms(comment.created_at));
    if comment.edited_at.is_some() {
        line.push_str(", edited");
    }
    line
}

/// Finds the thread to reply to. The id of any comment in it will do.
pub(super) fn find_comment_thread<'a>(
    threads: &'a [TaskCommentThreadView],
    reference: &str,
) -> Option<&'a TaskCommentThreadView> {
    threads.iter().find(|view| {
        view.comments
            .iter()
            .any(|comment| comment.id.as_str() == reference)
    })
}
