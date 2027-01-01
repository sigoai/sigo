//! E2E push payload encryption (AES-256-GCM via `aws-lc-rs`), payload fitting, Expo message
//! formatting, and input validators matching `contexts/notifications/src/{contract,server-types}.ts`.

use crate::bot_push::BotCardId;
use crate::ids::{
    AlertKey, BotOptionKey, CollapseId, DeliveryId, DoneTurnKey, InstallationId, RegistrationId,
    ThreadId,
};
use aws_lc_rs::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sigo_types::id::{BotId, ConversationId, CoreId, EnvironmentId, TaskId, TerminalId};
use sigo_types::secret::SecretBytes;

use sigo_inbox::{InboxRequest, TerminalReference};

pub(crate) const PUSH_TTL_SECONDS: u64 = 24 * 60 * 60;
pub(crate) const MAX_SEALED_PUSH_LENGTH: usize = 3072;
pub(crate) const SEAL_OVERHEAD_BYTES: usize = 12 + 16;
pub(crate) const MAX_PUSH_PLAINTEXT_BYTES: usize =
    (MAX_SEALED_PUSH_LENGTH / 4) * 3 - SEAL_OVERHEAD_BYTES;
pub(crate) const MAX_SEALED_FRONT_LENGTH: usize = 1024;
pub(crate) const MAX_FRONT_PLAINTEXT_BYTES: usize =
    (MAX_SEALED_FRONT_LENGTH / 4) * 3 - SEAL_OVERHEAD_BYTES;
pub(crate) const TAIL_LINES: usize = 6;

pub(crate) const PUSH_PLACEHOLDER_TITLE: &str = "Sigo";
pub(crate) const PUSH_PLACEHOLDER_BODY: &str = "New notification. Open Sigo to view.";
pub(crate) const PUSH_REQUEST_CATEGORY: &str = "sigo.request";
pub(crate) const PUSH_BOT_QUESTION_CATEGORY: &str = "sigo.bot.question";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PushPlatform {
    Ios,
    Android,
}

impl PushPlatform {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Ios => "ios",
            Self::Android => "android",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "ios" => Some(Self::Ios),
            "android" => Some(Self::Android),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum PushAlertState {
    Blocked,
    Error,
    Done,
}

impl PushAlertState {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Blocked => "blocked",
            Self::Error => "error",
            Self::Done => "done",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum PushContentState {
    Blocked,
    Error,
    Done,
    Handled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BotPushCategory {
    Guardrail,
    Delivery,
    Error,
    Question,
    Pairing,
    /// An answer that nobody has looked at. A phone knows it as a delivery: released ones refuse a
    /// category that they do not know, and it is opened in the same way.
    #[serde(rename(serialize = "delivery"))]
    Reply,
}

impl BotPushCategory {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Guardrail => "guardrail",
            Self::Delivery => "delivery",
            Self::Error => "error",
            Self::Question => "question",
            Self::Pairing => "pairing",
            Self::Reply => "reply",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotPushOption {
    pub key: BotOptionKey,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotPushTarget {
    pub environment_id: EnvironmentId,
    pub bot_id: BotId,
    pub bot_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation_id: Option<ConversationId>,
    pub card_id: BotCardId,
    pub card_version: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_id: Option<TaskId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_number: Option<u64>,
    pub category: BotPushCategory,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<BotPushOption>>,
}

/// A terminal as clients name it (`terminalReferenceSchema`): a stored delivery says `address` instead.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[expect(clippy::struct_field_names, reason = "these are the names on the wire")]
pub(crate) struct PushTerminal {
    environment_id: EnvironmentId,
    core_id: CoreId,
    terminal_id: TerminalId,
}

impl From<TerminalReference> for PushTerminal {
    fn from(reference: TerminalReference) -> Self {
        Self {
            environment_id: reference.environment_id,
            core_id: reference.core_id,
            terminal_id: reference.address,
        }
    }
}

/// A blocked request as clients read it (`inboxRequestSchema`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PushRequest {
    reference: PushTerminal,
    created_at: u64,
    turn: u64,
    blocked_at: u64,
}

impl From<InboxRequest> for PushRequest {
    fn from(request: InboxRequest) -> Self {
        Self {
            reference: request.reference.into(),
            created_at: request.created_at,
            turn: request.turn,
            blocked_at: request.blocked_at,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PushContent {
    pub delivery_id: DeliveryId,
    pub state: PushContentState,
    pub title: String,
    pub message: Option<String>,
    pub tail: Vec<String>,
    pub thread: ThreadId,
    pub request: Option<PushRequest>,
    /// Where the alert leads when there is no `request` to name it, so that a tap opens it at once.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub terminal: Option<PushTerminal>,
    pub collapse: Option<CollapseId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bot: Option<BotPushTarget>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LiveActivityBotSummary {
    pub running: u32,
    pub waiting: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LiveActivityFront {
    pub title: String,
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bots: Option<LiveActivityBotSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct SealedEnvelope {
    pub registration: RegistrationId,
    pub sealed: String,
}

pub fn push_associated_data(registration: &RegistrationId) -> String {
    format!("Sigo push v1\n{}", registration.as_str())
}

pub(crate) fn live_activity_associated_data(installation: &InstallationId) -> String {
    format!("Sigo live activity v1\n{}", installation.as_str())
}

pub(crate) fn format_bot_live_activity_text(running: u32, waiting: u32) -> String {
    let tasks_label = if running == 1 { "task" } else { "tasks" };
    let need_label = if waiting == 1 { "needs" } else { "need" };
    format!("Bots · {running} {tasks_label} running · {waiting} {need_label} you")
}

pub(crate) fn request_key(request: &InboxRequest) -> AlertKey {
    AlertKey(
        serde_json::to_string(&json!([
            request.reference.environment_id,
            request.reference.core_id,
            request.reference.address,
            request.created_at,
            request.turn,
        ]))
        .unwrap_or_default(),
    )
}

pub(crate) fn terminal_alert_key(
    reference: &TerminalReference,
    turn: u64,
    state: PushAlertState,
) -> AlertKey {
    AlertKey(
        serde_json::to_string(&json!([
            reference.environment_id,
            reference.core_id,
            reference.address,
            turn,
            state.as_str(),
        ]))
        .unwrap_or_default(),
    )
}

pub(crate) fn reminder_key(base_key: &AlertKey, reminded_at: u64) -> AlertKey {
    AlertKey(serde_json::to_string(&json!([base_key.0, "remind", reminded_at])).unwrap_or_default())
}

pub(crate) fn collapse_of(request: &InboxRequest) -> CollapseId {
    let key = request_key(request);
    let digest = Sha256::digest(key.0.as_bytes());
    CollapseId(URL_SAFE_NO_PAD.encode(digest)[..32].to_owned())
}

pub(crate) fn thread_of(reference: &TerminalReference) -> ThreadId {
    let digest = Sha256::digest(reference.key().as_bytes());
    ThreadId(URL_SAFE_NO_PAD.encode(digest)[..22].to_owned())
}

pub(crate) fn bot_collapse_of(key: &AlertKey) -> CollapseId {
    let digest = Sha256::digest(key.0.as_bytes());
    CollapseId(URL_SAFE_NO_PAD.encode(digest)[..32].to_owned())
}

pub(crate) fn bot_thread_of(environment_id: &EnvironmentId, bot_id: &BotId) -> ThreadId {
    let raw = serde_json::to_string(&["bot", environment_id.as_str(), bot_id.as_str()])
        .unwrap_or_default();
    let digest = Sha256::digest(raw.as_bytes());
    ThreadId(URL_SAFE_NO_PAD.encode(digest)[..22].to_owned())
}

pub(crate) fn done_turn_key(
    reference: &TerminalReference,
    created_at: Option<u64>,
    turn: u64,
) -> DoneTurnKey {
    let raw = serde_json::to_string(&json!([
        reference.environment_id,
        reference.core_id,
        reference.address,
        created_at,
        turn,
    ]))
    .unwrap_or_default();
    let digest = Sha256::digest(raw.as_bytes());
    DoneTurnKey(URL_SAFE_NO_PAD.encode(digest)[..22].to_owned())
}

/// Truncates `text` to at most `max_utf16_units` UTF-16 code units without splitting any scalar value
/// (matching JS `shorten` which avoids dangling UTF-16 surrogates).
pub(crate) fn shorten_utf16(text: &str, max_utf16_units: usize) -> String {
    let mut units = 0usize;
    let mut end_byte = 0usize;
    for (idx, ch) in text.char_indices() {
        let len16 = ch.len_utf16();
        if units + len16 > max_utf16_units {
            break;
        }
        units += len16;
        end_byte = idx + ch.len_utf8();
    }
    text[..end_byte].to_owned()
}

fn json_byte_len<T: Serialize>(value: &T) -> usize {
    serde_json::to_string(value).map_or(usize::MAX, |s| s.len())
}

/// Shrinks `PushContent` so its serialized JSON fits within `max_bytes`: drops trailing lines
/// oldest-first, then truncates `message`, then truncates `title`.
pub(crate) fn fit_push_content(mut content: PushContent, max_bytes: usize) -> PushContent {
    while json_byte_len(&content) > max_bytes && !content.tail.is_empty() {
        content.tail.remove(0);
    }
    // Trim `message`
    loop {
        let size = json_byte_len(&content);
        if size <= max_bytes {
            break;
        }
        let Some(ref msg) = content.message else {
            break;
        };
        if msg.is_empty() {
            content.message = None;
            break;
        }
        let excess = size - max_bytes;
        let current_u16 = msg.encode_utf16().count();
        let drop_u16 = excess.div_ceil(3).saturating_add(1);
        let kept = shorten_utf16(msg, current_u16.saturating_sub(drop_u16));
        content.message = if kept.is_empty() {
            None
        } else {
            Some(format!("{kept}…"))
        };
    }
    // Trim `title`
    loop {
        let size = json_byte_len(&content);
        if size <= max_bytes {
            break;
        }
        if content.title.is_empty() {
            break;
        }
        let excess = size - max_bytes;
        let current_u16 = content.title.encode_utf16().count();
        let drop_u16 = excess.div_ceil(3).saturating_add(1);
        let kept = shorten_utf16(&content.title, current_u16.saturating_sub(drop_u16));
        content.title = if kept.is_empty() {
            String::new()
        } else {
            format!("{kept}…")
        };
    }
    content
}

/// Shrinks `LiveActivityFront` so its serialized JSON fits within `max_bytes`: truncates `message`
/// first, then `title`.
pub(crate) fn fit_live_activity_front(
    mut front: LiveActivityFront,
    max_bytes: usize,
) -> LiveActivityFront {
    loop {
        let size = json_byte_len(&front);
        if size <= max_bytes {
            break;
        }
        let Some(ref msg) = front.message else {
            break;
        };
        if msg.is_empty() {
            front.message = None;
            break;
        }
        let excess = size - max_bytes;
        let current_u16 = msg.encode_utf16().count();
        let drop_u16 = excess.div_ceil(3).saturating_add(1);
        let kept = shorten_utf16(msg, current_u16.saturating_sub(drop_u16));
        front.message = if kept.is_empty() {
            None
        } else {
            Some(format!("{kept}…"))
        };
    }
    loop {
        let size = json_byte_len(&front);
        if size <= max_bytes {
            break;
        }
        if front.title.is_empty() {
            break;
        }
        let excess = size - max_bytes;
        let current_u16 = front.title.encode_utf16().count();
        let drop_u16 = excess.div_ceil(3).saturating_add(1);
        let kept = shorten_utf16(&front.title, current_u16.saturating_sub(drop_u16));
        front.title = if kept.is_empty() {
            String::new()
        } else {
            format!("{kept}…")
        };
    }
    front
}

/// Why a push payload could not be sealed for a device.
#[derive(Debug, thiserror::Error)]
pub enum SealError {
    #[error("invalid encryption key base64")]
    KeyEncoding,

    #[error("invalid AES-256-GCM key length")]
    KeyLength,

    #[error("CSPRNG failure sealing push payload")]
    Random,

    #[error("AES-256-GCM seal failed")]
    Seal,

    #[error(transparent)]
    Encode(#[from] serde_json::Error),
}

/// AES-256-GCM sealing: `iv (12) || ciphertext || tag (16)` encoded as standard base64.
pub(crate) fn seal_with(
    key_b64: &str,
    associated_data: &str,
    plaintext: &str,
) -> Result<String, SealError> {
    let key_bytes = STANDARD
        .decode(key_b64)
        .map(SecretBytes::new)
        .map_err(|_| SealError::KeyEncoding)?;
    let unbound = UnboundKey::new(&AES_256_GCM, key_bytes.expose_secret())
        .map_err(|_| SealError::KeyLength)?;
    let key = LessSafeKey::new(unbound);

    let rng = SystemRandom::new();
    let mut iv = [0u8; 12];
    rng.fill(&mut iv).map_err(|_| SealError::Random)?;

    let mut in_out = plaintext.as_bytes().to_vec();
    key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(iv),
        Aad::from(associated_data.as_bytes()),
        &mut in_out,
    )
    .map_err(|_| SealError::Seal)?;

    let mut packet = Vec::with_capacity(12 + in_out.len());
    packet.extend_from_slice(&iv);
    packet.extend_from_slice(&in_out);
    Ok(STANDARD.encode(packet))
}

pub(crate) fn seal_push_content(
    registration: &RegistrationId,
    encryption_key: &str,
    content: &PushContent,
) -> Result<SealedEnvelope, SealError> {
    let plaintext = serde_json::to_string(content)?;
    let sealed = seal_with(
        encryption_key,
        &push_associated_data(registration),
        &plaintext,
    )?;
    Ok(SealedEnvelope {
        registration: registration.clone(),
        sealed,
    })
}

/// Builds a sealed Expo Push JSON message (`to` is included for direct Expo and stripped when
/// forwarding through Service/credential gateways).
pub(crate) fn build_push_message(
    token: &str,
    platform: PushPlatform,
    envelope: &SealedEnvelope,
    content: &PushContent,
    badge: u32,
) -> Value {
    let bot_category = content.bot.as_ref().map(|b| b.category);
    let (interruption_level, priority) = if content.state == PushContentState::Handled {
        ("passive", "high")
    } else if let Some(cat) = bot_category {
        match cat {
            BotPushCategory::Guardrail | BotPushCategory::Question => ("time-sensitive", "high"),
            BotPushCategory::Delivery
            | BotPushCategory::Error
            | BotPushCategory::Pairing
            | BotPushCategory::Reply => ("active", "high"),
        }
    } else {
        match content.state {
            PushContentState::Blocked => ("time-sensitive", "high"),
            PushContentState::Error => ("active", "high"),
            PushContentState::Done => ("passive", "normal"),
            PushContentState::Handled => ("passive", "high"),
        }
    };

    let mut obj = Map::new();
    obj.insert("to".to_owned(), Value::String(token.to_owned()));
    obj.insert("ttl".to_owned(), json!(PUSH_TTL_SECONDS));
    obj.insert("priority".to_owned(), Value::String(priority.to_owned()));
    obj.insert(
        "data".to_owned(),
        json!({
            "registration": envelope.registration,
            "sealed": envelope.sealed,
        }),
    );

    if platform == PushPlatform::Android {
        return Value::Object(obj);
    }

    let category_id: Option<&'static str> = if content.state == PushContentState::Handled {
        None
    } else if let Some(cat) = bot_category {
        (cat == BotPushCategory::Question).then_some(PUSH_BOT_QUESTION_CATEGORY)
    } else if content.state == PushContentState::Blocked {
        Some(PUSH_REQUEST_CATEGORY)
    } else {
        None
    };

    obj.insert(
        "title".to_owned(),
        Value::String(PUSH_PLACEHOLDER_TITLE.to_owned()),
    );
    obj.insert(
        "body".to_owned(),
        Value::String(PUSH_PLACEHOLDER_BODY.to_owned()),
    );
    obj.insert("mutableContent".to_owned(), Value::Bool(true));
    obj.insert(
        "interruptionLevel".to_owned(),
        Value::String(interruption_level.to_owned()),
    );
    obj.insert("badge".to_owned(), json!(badge.min(9999)));
    if let Some(cat) = category_id {
        obj.insert("categoryId".to_owned(), Value::String(cat.to_owned()));
    }
    if let Some(ref collapse) = content.collapse
        && !collapse.0.is_empty()
    {
        obj.insert("collapseId".to_owned(), Value::String(collapse.0.clone()));
    }
    Value::Object(obj)
}

/// Validates a canonical hyphenated UUID (matches Zod `z.uuid()`).
pub fn is_valid_uuid(raw: &str) -> bool {
    raw.len() == 36
        && [8, 13, 18, 23]
            .iter()
            .all(|&idx| raw.as_bytes().get(idx) == Some(&b'-'))
        && uuid::Uuid::parse_str(raw).is_ok()
}

/// Validates a 32-byte AES-256 key encoded as standard base64 (`/^[A-Za-z0-9+/]{43}=$/`).
pub fn is_valid_aes256_b64_key(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    let Some((b'=', body)) = bytes.split_last() else {
        return false;
    };
    if bytes.len() != 44 {
        return false;
    }
    if !body
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || *b == b'+' || *b == b'/')
    {
        return false;
    }
    STANDARD
        .decode(raw)
        .is_ok_and(|decoded| decoded.len() == 32)
}

/// Validates an Expo Push token (`/^(?:Expo|Exponent)PushToken\[[A-Za-z0-9_-]+\]$/`, max 256).
pub fn is_valid_expo_token(raw: &str) -> bool {
    if raw.len() > 256 {
        return false;
    }
    let inner = raw
        .strip_prefix("ExpoPushToken[")
        .or_else(|| raw.strip_prefix("ExponentPushToken["))
        .and_then(|rest| rest.strip_suffix(']'));
    let Some(inner) = inner else {
        return false;
    };
    !inner.is_empty()
        && inner
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Validates a 32-byte base64url gateway secret (`/^[A-Za-z0-9_-]{43}$/`).
pub fn is_valid_gateway_secret(raw: &str) -> bool {
    raw.len() == 43
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

#[cfg(test)]
mod tests {
    use aws_lc_rs::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};

    use super::*;

    #[test]
    fn seal_roundtrip_matches_iv_ciphertext_tag_format() {
        let key_bytes = [7u8; 32];
        let key_b64 = STANDARD.encode(key_bytes);
        assert!(is_valid_aes256_b64_key(&key_b64));

        let reg = "550e8400-e29b-41d4-a716-446655440000";
        assert!(is_valid_uuid(reg));
        let aad = push_associated_data(&reg.parse().unwrap());
        let sealed_b64 = seal_with(&key_b64, &aad, r#"{"state":"blocked"}"#).unwrap();

        let packet = STANDARD.decode(&sealed_b64).unwrap();
        let iv: [u8; 12] = packet[..12].try_into().unwrap();
        let mut ct_and_tag = packet[12..].to_vec();
        let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &key_bytes).unwrap());
        let plain = key
            .open_in_place(
                Nonce::assume_unique_for_key(iv),
                Aad::from(aad.as_bytes()),
                &mut ct_and_tag,
            )
            .unwrap();
        assert_eq!(
            std::str::from_utf8(plain).unwrap(),
            r#"{"state":"blocked"}"#
        );
    }

    #[test]
    fn fit_push_content_drops_oldest_tail_then_trims_message_then_title() {
        let content = PushContent {
            delivery_id: "550e8400-e29b-41d4-a716-446655440000".parse().unwrap(),
            state: PushContentState::Blocked,
            title: "agent-title".to_owned(),
            message: Some("m".repeat(300)),
            tail: vec!["oldest-line".to_owned(), "newest-line".to_owned()],
            thread: ThreadId("thread-id".to_owned()),
            request: None,
            terminal: None,
            collapse: Some(CollapseId("collapse-id".to_owned())),
            bot: None,
        };
        let fitted = fit_push_content(content, 240);
        assert!(json_byte_len(&fitted) <= 240);
        assert_eq!(fitted.tail, Vec::<String>::new());
        assert!(fitted.message.as_deref().is_some_and(|m| m.ends_with('…')));
    }

    #[test]
    fn build_push_message_formats_ios_and_android_tiers() {
        let env = SealedEnvelope {
            registration: "550e8400-e29b-41d4-a716-446655440000".parse().unwrap(),
            sealed: "AAAA".to_owned(),
        };
        let blocked = PushContent {
            delivery_id: "550e8400-e29b-41d4-a716-446655440000".parse().unwrap(),
            state: PushContentState::Blocked,
            title: "t".to_owned(),
            message: None,
            tail: vec![],
            thread: ThreadId("th".to_owned()),
            request: None,
            terminal: None,
            collapse: Some(CollapseId("col-1".to_owned())),
            bot: None,
        };
        let ios = build_push_message("ExpoPushToken[abc]", PushPlatform::Ios, &env, &blocked, 2);
        assert_eq!(ios["title"], "Sigo");
        assert_eq!(ios["mutableContent"], true);
        assert_eq!(ios["interruptionLevel"], "time-sensitive");
        assert_eq!(ios["priority"], "high");
        assert_eq!(ios["categoryId"], "sigo.request");
        assert_eq!(ios["collapseId"], "col-1");
        assert_eq!(ios["badge"], 2);

        let android = build_push_message(
            "ExpoPushToken[abc]",
            PushPlatform::Android,
            &env,
            &blocked,
            2,
        );
        assert!(android.get("title").is_none());
        assert!(android.get("mutableContent").is_none());
        assert_eq!(android["priority"], "high");

        let mut handled = blocked;
        handled.state = PushContentState::Handled;
        let ios_handled =
            build_push_message("ExpoPushToken[abc]", PushPlatform::Ios, &env, &handled, 0);
        assert_eq!(ios_handled["interruptionLevel"], "passive");
        assert_eq!(ios_handled["priority"], "high");
        assert!(ios_handled.get("categoryId").is_none());
        assert_eq!(ios_handled["collapseId"], "col-1");
    }

    #[test]
    fn validators_match_contract_rules() {
        assert!(is_valid_expo_token("ExpoPushToken[abc_123-XYZ]"));
        assert!(is_valid_expo_token("ExponentPushToken[abc]"));
        assert!(!is_valid_expo_token("ExpoPushToken[]"));
        assert!(!is_valid_expo_token("BadToken[abc]"));
        assert!(is_valid_gateway_secret(&"a".repeat(43)));
        assert!(!is_valid_gateway_secret(&"a".repeat(42)));
    }
}
