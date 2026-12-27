use crate::types::SpaceRepositoryInfo;
use serde_json::{Map, Value};
use sigo_layout_machine::VersionedLayoutDocument;
use sigo_types::id::SpaceId;
use std::collections::BTreeMap;

pub(super) fn extract_places_from_topic_view(view: &Value) -> BTreeMap<SpaceId, String> {
    let mut places = BTreeMap::new();
    if let Some(obj) = view.get("places").and_then(Value::as_object) {
        for (k, v) in obj {
            if let (Some(path), Ok(key)) = (v.as_str(), k.parse()) {
                places.insert(key, path.to_owned());
            }
        }
    }
    places
}

pub(super) fn extract_pending_repositories_from_topic_view(view: &Value) -> Vec<SpaceId> {
    view.get("pendingRepositories")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .filter_map(|key| key.parse().ok())
                .collect()
        })
        .unwrap_or_default()
}

pub(super) fn build_topic_view_value(
    doc: &VersionedLayoutDocument,
    places: &BTreeMap<SpaceId, String>,
    home: Option<&str>,
    repositories: &BTreeMap<SpaceId, SpaceRepositoryInfo>,
    pending_repositories: &[SpaceId],
) -> Value {
    let mut obj = Map::new();
    obj.insert(String::from("version"), Value::from(doc.version));
    obj.insert(
        String::from("value"),
        doc.raw.clone().unwrap_or(Value::Null),
    );
    if !places.is_empty() {
        let mut p = Map::new();
        for (k, v) in places {
            p.insert(k.to_string(), Value::String(v.clone()));
        }
        obj.insert(String::from("places"), Value::Object(p));
    }
    if let Some(h) = home {
        obj.insert(String::from("home"), Value::String(h.to_owned()));
    }
    if !repositories.is_empty() {
        let mut repos_obj = Map::new();
        for (k, repo) in repositories {
            if let Ok(val) = serde_json::to_value(repo) {
                repos_obj.insert(k.to_string(), val);
            }
        }
        if !repos_obj.is_empty() {
            obj.insert(String::from("repositories"), Value::Object(repos_obj));
        }
    }
    if !pending_repositories.is_empty() {
        obj.insert(
            String::from("pendingRepositories"),
            Value::Array(
                pending_repositories
                    .iter()
                    .map(|id| Value::String(id.to_string()))
                    .collect(),
            ),
        );
    }
    Value::Object(obj)
}
