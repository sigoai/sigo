use super::{
    Error, ServiceError, ServiceResult, StreamedPullHeader, Value, WorkspaceChangeRecord,
    WorkspaceRole,
};

/// Owns the response bytes until the replica writer can deserialize each row
/// directly into staging. No SQLite work runs inside the HTTP future.
pub struct StreamedPull(pub(super) bytes::Bytes);

impl StreamedPull {
    pub fn parse(
        self,
        on_snapshot_item: impl FnMut(&str, Value) -> Result<(), SnapshotItemError>,
    ) -> ServiceResult<StreamedPullHeader> {
        parse_streamed_pull_envelope(&self.0, on_snapshot_item)
    }
}

/// Why a snapshot consumer stopped the stream.
#[derive(Debug, Error)]
#[error("{0}")]
pub struct SnapshotItemError(String);

impl From<String> for SnapshotItemError {
    fn from(reason: String) -> Self {
        Self(reason)
    }
}

impl From<&str> for SnapshotItemError {
    fn from(reason: &str) -> Self {
        Self(reason.to_owned())
    }
}

fn parse_streamed_pull_envelope<F>(
    bytes: &[u8],
    mut on_snapshot_item: F,
) -> ServiceResult<StreamedPullHeader>
where
    F: FnMut(&str, Value) -> Result<(), SnapshotItemError>,
{
    use serde::de::{self, DeserializeSeed, MapAccess, SeqAccess, Visitor};

    struct EnvelopeSeed<'a, F>(&'a mut F);
    impl<'de, F: FnMut(&str, Value) -> Result<(), SnapshotItemError>> DeserializeSeed<'de>
        for EnvelopeSeed<'_, F>
    {
        type Value = StreamedPullHeader;
        fn deserialize<D: de::Deserializer<'de>>(
            self,
            deserializer: D,
        ) -> Result<Self::Value, D::Error> {
            struct EnvVisitor<'a, F>(&'a mut F);
            impl<'de, F: FnMut(&str, Value) -> Result<(), SnapshotItemError>> Visitor<'de>
                for EnvVisitor<'_, F>
            {
                type Value = StreamedPullHeader;
                fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                    f.write_str("oRPC pull response envelope")
                }
                fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                    let mut result = None;
                    while let Some(key) = map.next_key::<String>()? {
                        if key == "json" {
                            result = Some(map.next_value_seed(PullSeed(self.0))?);
                        } else {
                            let _: de::IgnoredAny = map.next_value()?;
                        }
                    }
                    result.ok_or_else(|| de::Error::missing_field("json"))
                }
            }
            deserializer.deserialize_map(EnvVisitor(self.0))
        }
    }

    struct PullSeed<'a, F>(&'a mut F);
    impl<'de, F: FnMut(&str, Value) -> Result<(), SnapshotItemError>> DeserializeSeed<'de>
        for PullSeed<'_, F>
    {
        type Value = StreamedPullHeader;
        fn deserialize<D: de::Deserializer<'de>>(
            self,
            deserializer: D,
        ) -> Result<Self::Value, D::Error> {
            struct PullVisitor<'a, F>(&'a mut F);
            impl<'de, F: FnMut(&str, Value) -> Result<(), SnapshotItemError>> Visitor<'de>
                for PullVisitor<'_, F>
            {
                type Value = StreamedPullHeader;
                fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                    f.write_str("WorkspacePullOutput")
                }
                fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                    let mut mode: Option<String> = None;
                    let mut seq: Option<i64> = None;
                    let mut workspace_key: Option<String> = None;
                    let mut role: Option<WorkspaceRole> = None;
                    let mut changes: Option<Vec<WorkspaceChangeRecord>> = None;
                    while let Some(key) = map.next_key::<String>()? {
                        match key.as_str() {
                            "mode" => mode = Some(map.next_value()?),
                            "seq" => seq = Some(map.next_value()?),
                            "workspaceKey" => workspace_key = Some(map.next_value()?),
                            "role" => role = Some(map.next_value()?),
                            "changes" => changes = Some(map.next_value()?),
                            "collections" => {
                                map.next_value_seed(CollectionsSeqSeed(self.0))?;
                            }
                            _ => {
                                let _: de::IgnoredAny = map.next_value()?;
                            }
                        }
                    }
                    let mode = mode.ok_or_else(|| de::Error::missing_field("mode"))?;
                    let seq = seq.ok_or_else(|| de::Error::missing_field("seq"))?;
                    let workspace_key =
                        workspace_key.ok_or_else(|| de::Error::missing_field("workspaceKey"))?;
                    let role = role.ok_or_else(|| de::Error::missing_field("role"))?;
                    match mode.as_str() {
                        "snapshot" => Ok(StreamedPullHeader::Snapshot {
                            seq,
                            workspace_key,
                            role,
                        }),
                        "delta" => Ok(StreamedPullHeader::Delta {
                            seq,
                            workspace_key,
                            role,
                            changes: changes.unwrap_or_default(),
                        }),
                        other => Err(de::Error::custom(format!("unexpected pull mode {other}"))),
                    }
                }
            }
            deserializer.deserialize_map(PullVisitor(self.0))
        }
    }

    struct CollectionsSeqSeed<'a, F>(&'a mut F);
    impl<'de, F: FnMut(&str, Value) -> Result<(), SnapshotItemError>> DeserializeSeed<'de>
        for CollectionsSeqSeed<'_, F>
    {
        type Value = ();
        fn deserialize<D: de::Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
            struct SeqVisitor<'a, F>(&'a mut F);
            impl<'de, F: FnMut(&str, Value) -> Result<(), SnapshotItemError>> Visitor<'de>
                for SeqVisitor<'_, F>
            {
                type Value = ();
                fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                    f.write_str("snapshot collections array")
                }
                fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
                    while seq.next_element_seed(OneCollectionSeed(self.0))?.is_some() {}
                    Ok(())
                }
            }
            deserializer.deserialize_seq(SeqVisitor(self.0))
        }
    }

    struct OneCollectionSeed<'a, F>(&'a mut F);
    impl<'de, F: FnMut(&str, Value) -> Result<(), SnapshotItemError>> DeserializeSeed<'de>
        for OneCollectionSeed<'_, F>
    {
        type Value = ();
        fn deserialize<D: de::Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
            struct ColVisitor<'a, F>(&'a mut F);
            impl<'de, F: FnMut(&str, Value) -> Result<(), SnapshotItemError>> Visitor<'de>
                for ColVisitor<'_, F>
            {
                type Value = ();
                fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                    f.write_str("WorkspaceSnapshotCollection")
                }
                fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
                    let mut collection: Option<String> = None;
                    let mut deferred_items: Option<Vec<Value>> = None;
                    while let Some(key) = map.next_key::<String>()? {
                        match key.as_str() {
                            "collection" => {
                                let name: String = map.next_value()?;
                                if let Some(items) = deferred_items.take() {
                                    for item in items {
                                        (self.0)(&name, item).map_err(de::Error::custom)?;
                                    }
                                }
                                collection = Some(name);
                            }
                            "items" => {
                                if let Some(ref name) = collection {
                                    map.next_value_seed(ItemsSeqSeed {
                                        collection: name,
                                        callback: self.0,
                                    })?;
                                } else {
                                    deferred_items = Some(map.next_value()?);
                                }
                            }
                            _ => {
                                let _: de::IgnoredAny = map.next_value()?;
                            }
                        }
                    }
                    Ok(())
                }
            }
            deserializer.deserialize_map(ColVisitor(self.0))
        }
    }

    struct ItemsSeqSeed<'a, F> {
        collection: &'a str,
        callback: &'a mut F,
    }
    impl<'de, F: FnMut(&str, Value) -> Result<(), SnapshotItemError>> DeserializeSeed<'de>
        for ItemsSeqSeed<'_, F>
    {
        type Value = ();
        fn deserialize<D: de::Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
            struct ItemsVisitor<'a, F> {
                collection: &'a str,
                callback: &'a mut F,
            }
            impl<'de, F: FnMut(&str, Value) -> Result<(), SnapshotItemError>> Visitor<'de>
                for ItemsVisitor<'_, F>
            {
                type Value = ();
                fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                    f.write_str("snapshot items array")
                }
                fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
                    while let Some(item) = seq.next_element::<Value>()? {
                        (self.callback)(self.collection, item).map_err(de::Error::custom)?;
                    }
                    Ok(())
                }
            }
            deserializer.deserialize_seq(ItemsVisitor {
                collection: self.collection,
                callback: self.callback,
            })
        }
    }

    let mut de = serde_json::Deserializer::from_slice(bytes);
    EnvelopeSeed(&mut on_snapshot_item)
        .deserialize(&mut de)
        .map_err(ServiceError::InvalidJson)
}
