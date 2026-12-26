//! Gateway registration, credential route, and device-registration queries on
//! `notifications.sqlite`.

use std::collections::HashSet;

use super::read_device;
use crate::ids::RegistrationId;
use rusqlite::{OptionalExtension, params};
use sigo_types::id::DeviceId;
use sigo_types::secret::SecretString;

use super::{GatewayCredentialRow, GatewaySyncRow, NotificationsStore, PushPlatform};

impl NotificationsStore {
    pub(crate) fn list_gateway_desired(
        &self,
        trusted: &HashSet<DeviceId>,
    ) -> Vec<(DeviceId, SecretString, PushPlatform)> {
        self.with_existing(|conn| {
            let mut stmt = conn.prepare(
                "SELECT device, token, platform FROM registrations
                 WHERE token <> '' AND platform IN ('ios', 'android')",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok((
                    read_device(row, 0)?,
                    SecretString::new(row.get(1)?),
                    row.get::<_, String>(2)?,
                ))
            })?;
            let mut out = Vec::new();
            for row in rows {
                let Ok((device, token, plat)) = row else {
                    continue;
                };
                if !trusted.contains(&device) {
                    continue;
                }
                if let Some(platform) = PushPlatform::parse(&plat) {
                    out.push((device, token, platform));
                }
            }
            Ok(out)
        })
        .unwrap_or_default()
    }

    pub(crate) fn list_gateway_synced(&self) -> Vec<GatewaySyncRow> {
        self.with_existing(|conn| {
            let mut stmt =
                conn.prepare("SELECT device, service, token, platform FROM gateway_registrations")?;
            let rows = stmt
                .query_map([], |row| {
                    Ok(GatewaySyncRow {
                        device: read_device(row, 0)?,
                        service: row.get(1)?,
                        token: SecretString::new(row.get(2)?),
                        platform: row.get(3)?,
                    })
                })?
                .filter_map(Result::ok)
                .collect();
            Ok(rows)
        })
        .unwrap_or_default()
    }

    pub(crate) fn upsert_gateway_synced(
        &self,
        device: &DeviceId,
        service: &str,
        token: &str,
        platform: PushPlatform,
    ) {
        let _ = self.with_existing(|conn| {
            conn.execute(
                "INSERT INTO gateway_registrations (device, service, token, platform)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(device) DO UPDATE SET
                   service = excluded.service,
                   token = excluded.token,
                   platform = excluded.platform",
                params![device.as_str(), service, token, platform.as_str()],
            )
        });
    }

    pub(crate) fn delete_gateway_synced(&self, device: &DeviceId) {
        let _ = self.with_existing(|conn| {
            conn.execute(
                "DELETE FROM gateway_registrations WHERE device = ?1",
                params![device.as_str()],
            )
        });
    }

    pub(crate) fn is_gateway_synced(&self, device: &DeviceId, service: &str, token: &str) -> bool {
        self.with_existing(|conn| {
            conn.query_row(
                "SELECT 1 FROM gateway_registrations WHERE device = ?1 AND service = ?2 AND token = ?3",
                params![device.as_str(), service, token],
                |_| Ok(true),
            )
            .optional()
        })
        .flatten()
        .unwrap_or(false)
    }

    pub(crate) fn active_credential_route(
        &self,
        device: &DeviceId,
        registration: &RegistrationId,
    ) -> Option<(String, SecretString)> {
        self.with_existing(|conn| {
            conn.query_row(
                "SELECT gateway, credential FROM gateway_credentials
                 WHERE device = ?1 AND registration = ?2 AND current = 1",
                params![device.as_str(), registration],
                |row| Ok((row.get(0)?, SecretString::new(row.get(1)?))),
            )
            .optional()
        })
        .flatten()
    }

    pub(crate) fn list_gateway_credentials(&self) -> Vec<GatewayCredentialRow> {
        self.with_existing(|conn| {
            let mut stmt = conn.prepare(
                "SELECT credential, device, gateway, registration, current FROM gateway_credentials",
            )?;
            let rows = stmt
                .query_map([], |row| {
                    Ok(GatewayCredentialRow {
                        credential: SecretString::new(row.get(0)?),
                        device: read_device(row, 1)?,
                        gateway: row.get(2)?,
                        registration: row.get(3)?,
                        current: row.get::<_, i64>(4)? != 0,
                    })
                })?
                .filter_map(Result::ok)
                .collect();
            Ok(rows)
        })
        .unwrap_or_default()
    }

    pub(crate) fn delete_gateway_credential(&self, credential: &str) {
        let _ = self.with_existing(|conn| {
            conn.execute(
                "DELETE FROM gateway_credentials WHERE credential = ?1",
                params![credential],
            )
        });
    }

    pub(crate) fn registration_with_token(&self, device: &DeviceId) -> Option<RegistrationId> {
        self.with_existing(|conn| {
            conn.query_row(
                "SELECT registration FROM registrations WHERE device = ?1 AND token <> ''",
                params![device.as_str()],
                |row| row.get::<_, RegistrationId>(0),
            )
            .optional()
        })
        .flatten()
    }

    pub(crate) fn registration_any(&self, device: &DeviceId) -> Option<RegistrationId> {
        self.with_existing(|conn| {
            conn.query_row(
                "SELECT registration FROM registrations WHERE device = ?1",
                params![device.as_str()],
                |row| row.get::<_, RegistrationId>(0),
            )
            .optional()
        })
        .flatten()
    }
}
