//! Property tests for Task tree moves and legacy outbox mutation upgrades (ADR-0085).

use std::collections::{HashMap, HashSet};

use proptest::prelude::*;
use serde_json::{Value, json};
use sigo_types::test_support::PropTier;
use sigo_workspace_replica::{
    MOVE_TASK_MUTATION, MoveTaskPositionInput, ReplicaMutation, TaskMovePatch, TaskPriority,
    TaskRow, UPDATE_TASK_MUTATION, UpgradedOutboxMutation, preview_task_move,
    upgrade_workspace_outbox_mutation,
};
use uuid::Uuid;

#[derive(Debug, Clone)]
struct TaskTree {
    tasks: Vec<TaskRow>,
}

fn task_tree() -> impl Strategy<Value = TaskTree> {
    (1usize..=7, prop::collection::vec(0usize..=7, 1..=7)).prop_map(|(count, parents)| {
        let mut tasks = Vec::with_capacity(count);
        for index in 0..count {
            let id = format!("task-{index}");
            let parent = parents
                .get(index)
                .copied()
                .filter(|&parent_index| parent_index < index)
                .map(|parent_index| format!("task-{parent_index}"));
            tasks.push(TaskRow {
                id,
                number: Some(i64::try_from(index).unwrap() + 1),
                identifier: Some(format!("PAY-{}", index + 1)),
                title: format!("Task {index}"),
                status_id: "status_planned".to_owned(),
                priority: if index % 2 == 0 {
                    TaskPriority::High
                } else {
                    TaskPriority::Low
                },
                owner_id: None,
                due_date: None,
                description_markdown: String::new(),
                description_source: "client".to_owned(),
                project_id: Some(format!("project-{}", index % 2)),
                parent_task_id: parent,
                sub_task_order_key: Some(format!("a{index:020}")),
                manual_order_key: "aV".to_owned(),
                label_ids: vec![],
                created_by: "acct-1".to_owned(),
                created_at: 100 + i64::try_from(index).unwrap(),
                updated_at: 100 + i64::try_from(index).unwrap(),
                deleted_at: None,
                deleted_by: None,
            });
        }
        TaskTree { tasks }
    })
}

fn move_request(tree: &TaskTree) -> impl Strategy<Value = MoveTaskPositionInput> + use<> {
    let ids: Vec<String> = tree.tasks.iter().map(|task| task.id.clone()).collect();
    let targets: Vec<Option<String>> = std::iter::once(None)
        .chain(ids.iter().cloned().map(Some))
        .collect();
    (
        prop::collection::vec(prop::sample::select(ids), 1..=3),
        prop::sample::select(targets.clone()),
        prop::sample::select(targets),
        any::<bool>(),
    )
        .prop_map(
            |(ids, parent_task_id, before_task_id, keep)| MoveTaskPositionInput {
                ids,
                parent_task_id,
                before_task_id,
                keep_position_in_parent: keep.then_some(true),
            },
        )
}

fn json_value() -> impl Strategy<Value = Value> {
    prop_oneof![
        Just(Value::Null),
        any::<bool>().prop_map(Value::Bool),
        any::<i64>().prop_map(|value| json!(value)),
        any::<String>().prop_map(Value::String),
        prop::collection::vec(any::<String>(), 0..=3).prop_map(|values| json!(values)),
    ]
}

fn apply_patches(tree: &TaskTree, patches: &HashMap<String, TaskMovePatch>) -> Vec<TaskRow> {
    let mut tasks = tree.tasks.clone();
    for task in &mut tasks {
        if let Some(patch) = patches.get(&task.id) {
            if let Some(parent) = &patch.parent_task_id {
                task.parent_task_id = parent.clone();
            }
            if let Some(project) = &patch.project_id {
                task.project_id = project.clone();
            }
            if let Some(sub_task_order_key) = &patch.sub_task_order_key {
                task.sub_task_order_key = sub_task_order_key.clone();
            }
            if let Some(updated_at) = patch.updated_at {
                task.updated_at = updated_at;
            }
        }
    }
    tasks
}

fn has_cycle(tasks: &[TaskRow]) -> bool {
    let by_id: HashMap<&str, &TaskRow> =
        tasks.iter().map(|task| (task.id.as_str(), task)).collect();
    for task in tasks {
        let mut seen = HashSet::new();
        let mut current = Some(task.id.as_str());
        while let Some(id) = current {
            if !seen.insert(id) {
                return true;
            }
            current = by_id.get(id).and_then(|row| row.parent_task_id.as_deref());
        }
    }
    false
}

fn descendants(tasks: &[TaskRow], root_ids: &HashSet<String>) -> HashSet<String> {
    let mut children: HashMap<&str, Vec<&str>> = HashMap::new();
    for task in tasks {
        if let Some(parent) = task.parent_task_id.as_deref() {
            children.entry(parent).or_default().push(task.id.as_str());
        }
    }
    let mut seen = HashSet::new();
    let mut pending: Vec<&str> = root_ids.iter().map(String::as_str).collect();
    while let Some(id) = pending.pop() {
        for child in children.get(id).into_iter().flatten() {
            if seen.insert((*child).to_owned()) {
                pending.push(child);
            }
        }
    }
    seen
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Unit))]

    #[test]
    fn prop_task_move_is_acyclic_and_respects_deleted_and_position_rules(
        (tree, request) in task_tree().prop_flat_map(|tree| (Just(tree.clone()), move_request(&tree))),
    ) {
        let patches = preview_task_move(&tree.tasks, &request, 500);
        if patches.is_empty() {
            return Ok(());
        }
        let moved = apply_patches(&tree, &patches);
        prop_assert!(!has_cycle(&moved));

        let ids: HashSet<&str> = request.ids.iter().map(String::as_str).collect();
        prop_assert_eq!(ids.len(), request.ids.len());
        let original_by_id: HashMap<&str, &TaskRow> =
            tree.tasks.iter().map(|task| (task.id.as_str(), task)).collect();
        for (id, patch) in &patches {
            let original = original_by_id.get(id.as_str()).expect("known task");
            prop_assert!(original.deleted_at.is_none());
            if request.keep_position_in_parent == Some(true) {
                prop_assert!(original.parent_task_id != request.parent_task_id);
            }
            if ids.contains(id.as_str()) {
                prop_assert_eq!(patch.parent_task_id.clone(), Some(request.parent_task_id.clone()));
            }
        }

        // Deleted nodes and deleted ancestors are rejected.
        let mut deleted_tree = tree.clone();
        if let Some(task) = deleted_tree.tasks.first_mut() {
            task.deleted_at = Some(900);
            let deleted_request = MoveTaskPositionInput {
                ids: vec![task.id.clone()],
                parent_task_id: None,
                before_task_id: None,
                keep_position_in_parent: None,
            };
            prop_assert!(preview_task_move(&deleted_tree.tasks, &deleted_request, 500).is_empty());
        }
        if tree.tasks.len() >= 2 {
            let mut ancestor_tree = tree.clone();
            ancestor_tree.tasks[0].deleted_at = Some(900);
            let child_id = ancestor_tree.tasks[1].id.clone();
            ancestor_tree.tasks[1].parent_task_id = Some(ancestor_tree.tasks[0].id.clone());
            let deleted_ancestor_request = MoveTaskPositionInput {
                ids: vec![child_id],
                parent_task_id: Some(ancestor_tree.tasks[0].id.clone()),
                before_task_id: None,
                keep_position_in_parent: None,
            };
            prop_assert!(preview_task_move(&ancestor_tree.tasks, &deleted_ancestor_request, 500).is_empty());
        }

        // Cycle creation is rejected: moving an ancestor under one of its descendants.
        let task = &tree.tasks[tree.tasks.len() - 1];
        let descendants = descendants(&tree.tasks, &HashSet::from([task.id.clone()]));
        if let Some(descendant) = descendants.into_iter().next() {
            let cycle_request = MoveTaskPositionInput {
                ids: vec![task.id.clone()],
                parent_task_id: Some(descendant),
                before_task_id: None,
                keep_position_in_parent: None,
            };
            prop_assert!(preview_task_move(&tree.tasks, &cycle_request, 500).is_empty());
        }
    }

    #[test]
    fn prop_task_move_cascades_project_to_all_descendants(
        tree in task_tree(),
    ) {
        let Some(first) = tree.tasks.first() else { return Ok(()); };
        let parent = tree.tasks.last().expect("non-empty");
        let request = MoveTaskPositionInput {
            ids: vec![first.id.clone()],
            parent_task_id: if parent.id == first.id { None } else { Some(parent.id.clone()) },
            before_task_id: None,
            keep_position_in_parent: None,
        };
        let patches = preview_task_move(&tree.tasks, &request, 700);
        if patches.is_empty() {
            return Ok(());
        }
        let expected_project = match request.parent_task_id.as_deref() {
            None => first.project_id.clone(),
            Some(parent_id) => tree
                .tasks
                .iter()
                .find(|task| task.id == parent_id)
                .and_then(|task| task.project_id.clone()),
        };
        prop_assert_eq!(
            patches.get(&first.id).and_then(|patch| patch.project_id.clone()),
            Some(expected_project.clone())
        );
        let descendants = descendants(&tree.tasks, &HashSet::from([first.id.clone()]));
        for descendant_id in descendants {
            let patch = patches.get(&descendant_id).expect("descendant patched");
            prop_assert_eq!(patch.project_id.clone(), Some(expected_project.clone()));
            prop_assert_eq!(patch.parent_task_id.clone(), None);
        }
        prop_assert!(patches.contains_key(&first.id));
    }

    #[test]
    fn prop_outbox_upgrade_is_lossless_or_archives(
        mutation_type in prop_oneof![Just(UPDATE_TASK_MUTATION.to_owned()), any::<String>()],
        payload in prop_oneof![
            json_value(),
            (any::<String>(), any::<Option<String>>()).prop_map(|(id, parent)| {
                json!({ "id": id, "parentTaskId": parent })
            }),
            (any::<String>(), any::<Option<String>>(), any::<String>()).prop_map(
                |(id, parent, title)| json!({ "id": id, "parentTaskId": parent, "title": title })
            ),
        ],
    ) {
        let mutation = ReplicaMutation {
            mutation_id: Uuid::new_v4().to_string(),
            mutation_type: mutation_type.clone(),
            payload: payload.clone(),
        };
        let upgraded = upgrade_workspace_outbox_mutation(&mutation);
        let object = payload.as_object();
        if mutation_type != UPDATE_TASK_MUTATION
            || !object.is_some_and(|obj| obj.contains_key("parentTaskId"))
        {
            prop_assert_eq!(upgraded, UpgradedOutboxMutation::Keep);
        } else {
            let obj = object.expect("object");
            let valid_id = obj
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(|id| !id.is_empty() && id.len() <= 64);
            let parent_valid = match obj.get("parentTaskId") {
                Some(Value::Null) => true,
                Some(Value::String(parent)) => !parent.is_empty() && parent.len() <= 64,
                _ => false,
            };
            if obj.len() == 2 && valid_id && parent_valid {
                let UpgradedOutboxMutation::Replace(replacement) = upgraded else {
                    panic!("expected lossless replacement");
                };
                prop_assert_eq!(replacement.mutation_id, mutation.mutation_id);
                prop_assert_eq!(replacement.mutation_type, MOVE_TASK_MUTATION);
                prop_assert_eq!(
                    replacement.payload.get("ids").cloned(),
                    obj.get("id").map(|id| json!([id])),
                );
                prop_assert_eq!(
                    replacement.payload.get("parentTaskId").cloned(),
                    obj.get("parentTaskId").cloned(),
                );
                prop_assert_eq!(
                    replacement.payload.get("keepPositionInParent").cloned(),
                    Some(json!(true)),
                );
            } else {
                prop_assert_eq!(upgraded, UpgradedOutboxMutation::Archive);
            }
        }
    }
}
