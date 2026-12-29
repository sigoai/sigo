//! What the models of custom endpoints answered when Sigo asked whether they see images (ADR-0124).

use rusqlite::{OptionalExtension, params};
use sigo_store::row_id;
use sigo_types::id::{CredentialId, ModelId};

use super::{ModelAccessStore, ModelStoreError};

impl ModelAccessStore {
    pub(crate) async fn kept_sight(
        &self,
        credential: &CredentialId,
        model: &ModelId,
    ) -> Result<Option<bool>, ModelStoreError> {
        let (credential, model) = (credential.to_owned(), model.to_owned());
        Ok(self
            .sqlite
            .read_async(move |conn| {
                Ok(conn
                    .query_row(
                        "SELECT sees_images FROM model_custom_sight
                         WHERE credential_id = ?1 AND model_id = ?2",
                        params![credential.as_str(), model.as_str()],
                        |row| row.get(0),
                    )
                    .optional()?)
            })
            .await?)
    }

    /// Does nothing when the endpoint was disconnected while it was asked.
    pub(crate) async fn keep_sight(
        &self,
        credential: &CredentialId,
        model: &ModelId,
        sees_images: bool,
        now_ms: i64,
    ) -> Result<(), ModelStoreError> {
        let (credential, model) = (credential.to_owned(), model.to_owned());
        Ok(self
            .sqlite
            .write_async(move |conn| {
                conn.execute(
                    "INSERT INTO model_custom_sight (credential_id, model_id, sees_images, checked_at)
                     SELECT id, ?2, ?3, ?4 FROM model_credentials WHERE id = ?1
                     ON CONFLICT(credential_id, model_id) DO UPDATE SET
                       sees_images = excluded.sees_images,
                       checked_at = excluded.checked_at",
                    params![credential.as_str(), model.as_str(), sees_images, now_ms],
                )?;
                Ok(())
            })
            .await?)
    }

    /// The models that Bots use on this endpoint.
    pub(crate) async fn models_in_use(
        &self,
        credential: &CredentialId,
    ) -> Result<Vec<ModelId>, ModelStoreError> {
        let credential = credential.to_owned();
        Ok(self
            .sqlite
            .read_async(move |conn| {
                let mut statement = conn.prepare(
                    "SELECT DISTINCT json_extract(brain_json, '$.modelId') FROM model_bot_models
                     WHERE json_extract(brain_json, '$.credentialId') = ?1",
                )?;
                let models =
                    statement.query_map(params![credential.as_str()], |row| row_id(row, 0))?;
                Ok(models.collect::<Result<_, _>>()?)
            })
            .await?)
    }
}
