//! One message of the long connection. Lark documents it nowhere for the international site; the
//! schema is the one of its own MIT-licensed SDKs.

use std::{collections::HashMap, time::Duration};

use base64::{Engine, engine::general_purpose::STANDARD};
use prost::Message;
use serde_json::{Value, json};
use tokio::time::Instant;

const PING: i32 = 0;
const DATA: i32 = 1;

/// Fragments that have not become whole after this long never will.
const FRAGMENT_LIFE: Duration = Duration::from_secs(10);
const FRAGMENTS: usize = 1024;
const OPEN_SETS: usize = 64;
pub(super) const LARGEST_EVENT: usize = 4 * 1024 * 1024;
const LARGEST_WAIT: usize = 4 * LARGEST_EVENT;

#[derive(Clone, PartialEq, Eq, Message)]
pub(crate) struct Header {
    #[prost(string, required, tag = "1")]
    pub key: String,
    #[prost(string, required, tag = "2")]
    pub value: String,
}

#[derive(Clone, PartialEq, Eq, Message)]
pub(crate) struct Frame {
    #[prost(uint64, required, tag = "1")]
    pub seq_id: u64,
    #[prost(uint64, required, tag = "2")]
    pub log_id: u64,
    #[prost(int32, required, tag = "3")]
    pub service: i32,
    #[prost(int32, required, tag = "4")]
    pub method: i32,
    #[prost(message, repeated, tag = "5")]
    pub headers: Vec<Header>,
    #[prost(string, optional, tag = "6")]
    pub payload_encoding: Option<String>,
    #[prost(string, optional, tag = "7")]
    pub payload_type: Option<String>,
    #[prost(bytes = "vec", optional, tag = "8")]
    pub payload: Option<Vec<u8>>,
    #[prost(string, optional, tag = "9")]
    pub log_id_new: Option<String>,
}

impl Header {
    fn new(key: &str, value: impl Into<String>) -> Self {
        Self {
            key: key.to_owned(),
            value: value.into(),
        }
    }
}

impl Frame {
    pub(super) fn ping(service: i32) -> Self {
        Self {
            service,
            method: PING,
            headers: vec![Header::new("type", "ping")],
            ..Self::default()
        }
    }

    pub(crate) fn header(&self, key: &str) -> Option<&str> {
        let found = self.headers.iter().find(|header| header.key == key)?;
        Some(&found.value)
    }

    pub(super) fn is_pong(&self) -> bool {
        self.method == PING && self.header("type") == Some("pong")
    }

    /// Card callbacks come as events too. `card` frames belong to an older callback, which cannot
    /// use a long connection.
    fn is_event(&self) -> bool {
        self.method == DATA && self.header("type") == Some("event")
    }

    /// The same frame, back with the outcome. Everything Lark sent is repeated, since it routes by
    /// some of it.
    pub(super) fn confirm(mut self, outcome: &Outcome, took: Duration) -> Self {
        self.headers
            .push(Header::new("biz_rt", took.as_millis().to_string()));
        let answer = match outcome {
            Outcome::Done => json!({"code": 200}),
            Outcome::Answered(answer) => {
                json!({"code": 200, "data": STANDARD.encode(answer.to_string())})
            }
            Outcome::Failed => json!({"code": 500}),
        };
        self.payload = Some(answer.to_string().into_bytes());
        self
    }
}

/// What became of an event.
#[derive(Debug)]
pub(super) enum Outcome {
    Done,
    /// Lark shows this to the person who pressed a button.
    Answered(Value),
    /// It was not stored, so Lark has to send it again.
    Failed,
}

/// An event with all its fragments joined, and the frame that is confirmed for it.
#[derive(Debug, PartialEq)]
pub(super) struct Event {
    pub frame: Frame,
    pub payload: Vec<u8>,
}

struct Set {
    since: Instant,
    parts: Vec<Option<Vec<u8>>>,
}

impl Set {
    fn size(&self) -> usize {
        self.parts.iter().flatten().map(Vec::len).sum()
    }
}

/// The fragments of one socket, joined as they come, in any order.
#[derive(Default)]
pub(super) struct Fragments(HashMap<String, Set>);

impl Fragments {
    /// The event that this frame completes. A frame that makes no sense is dropped, without a
    /// confirmation and without harm to the connection.
    pub(super) fn take(&mut self, mut frame: Frame, now: Instant) -> Option<Event> {
        self.0
            .retain(|_, set| now.duration_since(set.since) < FRAGMENT_LIFE);
        if !frame.is_event() {
            return None;
        }
        let id = frame.header("message_id").filter(|id| !id.is_empty())?;
        let sum: usize = frame.header("sum")?.parse().ok()?;
        let seq: usize = frame.header("seq")?.parse().ok()?;
        if !(1..=FRAGMENTS).contains(&sum) || seq >= sum {
            return None;
        }
        let id = id.to_owned();
        let part = frame.payload.take().unwrap_or_default();
        if sum == 1 {
            return Some(Event {
                frame,
                payload: part,
            });
        }
        let waiting: usize = self.0.values().map(Set::size).sum();
        if waiting.saturating_add(part.len()) > LARGEST_WAIT {
            self.0.remove(&id);
            return None;
        }
        if !self.0.contains_key(&id) && self.0.len() >= OPEN_SETS {
            let oldest = self.0.iter().min_by_key(|(_, set)| set.since);
            if let Some(oldest) = oldest.map(|(id, _)| id.clone()) {
                self.0.remove(&oldest);
            }
        }
        let set = self.0.entry(id.clone()).or_insert_with(|| Set {
            since: now,
            parts: vec![None; sum],
        });
        // Only a slot of the first length takes a part, so another `sum` cannot stretch the set.
        if set.parts.len() != sum {
            return None;
        }
        *set.parts.get_mut(seq)? = Some(part);
        if set.size() > LARGEST_EVENT {
            self.0.remove(&id);
            return None;
        }
        if set.parts.iter().any(Option::is_none) {
            return None;
        }
        let set = self.0.remove(&id)?;
        Some(Event {
            frame,
            payload: set.parts.into_iter().flatten().flatten().collect(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bytes(hex: &str) -> Vec<u8> {
        let digits: Vec<u8> = hex
            .bytes()
            .filter(|byte| !byte.is_ascii_whitespace())
            .collect();
        digits
            .chunks(2)
            .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
            .collect()
    }

    fn part(id: &str, sum: &str, seq: &str, payload: &[u8]) -> Frame {
        Frame {
            seq_id: (1 << 60) + 42,
            log_id: (1 << 61) + 99,
            service: 1,
            method: DATA,
            headers: vec![
                Header::new("type", "event"),
                Header::new("message_id", id),
                Header::new("sum", sum),
                Header::new("seq", seq),
            ],
            payload: Some(payload.to_vec()),
            ..Frame::default()
        }
    }

    /// The vectors come from the tests of an MIT-licensed client.
    #[test]
    fn a_frame_is_written_and_read_as_lark_does() {
        let full = Frame {
            seq_id: 1,
            log_id: 2,
            service: 3,
            method: 1,
            headers: vec![Header::new("type", "ping")],
            payload_encoding: Some("utf8".to_owned()),
            payload_type: Some("json".to_owned()),
            payload: Some(b"ab".to_vec()),
            log_id_new: Some("x".to_owned()),
        };
        let wire = bytes(
            "08011002180320012a0c0a0474797065120470696e673204757466383a046a736f6e420261624a0178",
        );
        assert_eq!(full.encode_to_vec(), wire);
        assert_eq!(Frame::decode(&*wire).unwrap(), full);
        let negative = Frame {
            service: -1,
            ..Frame::default()
        };
        let wire = bytes("0800100018ffffffffffffffffff012000");
        assert_eq!(negative.encode_to_vec(), wire);
        assert_eq!(Frame::decode(&*wire).unwrap(), negative);
        assert_eq!(
            Frame::ping(1).encode_to_vec(),
            bytes("08001000180120002a0c0a0474797065120470696e67")
        );
    }

    #[test]
    fn ids_of_64_bits_and_text_of_any_language_survive() {
        let frame = Frame {
            seq_id: u64::MAX,
            log_id: (1 << 62) + 987_654_321,
            service: -42,
            method: 1,
            headers: vec![Header::new("name", "\u{98de}\u{4e66} \u{1f680}")],
            payload: Some(vec![0, 1, 0x7f, 0x80, 0xff]),
            ..Frame::default()
        };
        assert_eq!(Frame::decode(&*frame.encode_to_vec()).unwrap(), frame);
    }

    #[test]
    fn fields_that_are_not_known_are_skipped() {
        let known = Frame::ping(1);
        let mut wire = known.encode_to_vec();
        wire.extend(bytes(
            "7896018101 0102030405060708 8a0103616263 950109 0a0b0c",
        ));
        wire.extend(bytes("2a08 0a016b 4805 120176"));
        let read = Frame::decode(&*wire).unwrap();
        assert_eq!(read.header("k"), Some("v"));
        assert_eq!(read.header("type"), Some("ping"));
    }

    #[test]
    fn a_frame_that_is_cut_off_or_too_long_is_an_error() {
        for (name, wire) in [
            ("truncated number", "0880"),
            (
                "number without an end",
                "0880808080808080808080808080808080808001",
            ),
            ("field 0", "0001"),
            ("unknown wire type", "7e"),
            ("fewer bytes than announced", "080010001800200042200102"),
            ("a length beyond memory", "42ffffffffffffffffff01"),
            ("truncated fixed64", "8101010203"),
            ("truncated fixed32", "95010102"),
        ] {
            assert!(Frame::decode(&*bytes(wire)).is_err(), "{name}");
        }
    }

    #[test]
    fn the_confirmation_repeats_the_frame_with_the_outcome() {
        let event = bytes(
            "08071009180120012a0d0a047479706512056576656e742a100a0a6d6573736167655f696412026d312a080a0373756d1201312a080a037365711201304210 7b22736368656d61223a22322e30227d",
        );
        let event = Fragments::default()
            .take(Frame::decode(&*event).unwrap(), Instant::now())
            .unwrap();
        assert_eq!(event.payload, br#"{"schema":"2.0"}"#);
        assert_eq!(
            event
                .frame
                .confirm(&Outcome::Done, Duration::from_millis(12))
                .encode_to_vec(),
            bytes(
                "08071009180120012a0d0a047479706512056576656e742a100a0a6d6573736167655f696412026d312a080a0373756d1201312a080a037365711201302a0c0a0662697a5f727412023132420c7b22636f6465223a3230307d"
            )
        );
        let failed = Frame::default().confirm(&Outcome::Failed, Duration::ZERO);
        assert_eq!(failed.payload.unwrap(), br#"{"code":500}"#);
        let toast = json!({"toast": {"type": "info", "content": "ok"}});
        let answered = Frame::default().confirm(&Outcome::Answered(toast.clone()), Duration::ZERO);
        let answered: Value = serde_json::from_slice(&answered.payload.unwrap()).unwrap();
        assert_eq!(answered["code"], 200);
        let data = STANDARD.decode(answered["data"].as_str().unwrap()).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&data).unwrap(), toast);
    }

    #[test]
    fn parts_join_in_any_order_even_where_they_cut_a_character() {
        let text = "\u{98de}\u{4e66}".as_bytes();
        let now = Instant::now();
        let mut fragments = Fragments::default();
        assert_eq!(fragments.take(part("m", "3", "2", &text[4..]), now), None);
        // Another message in between, and a part that comes twice.
        assert_eq!(fragments.take(part("n", "2", "0", b"other"), now), None);
        assert_eq!(fragments.take(part("m", "3", "1", b"wrong"), now), None);
        assert_eq!(fragments.take(part("m", "3", "1", &text[1..4]), now), None);
        let whole = fragments
            .take(part("m", "3", "0", &text[..1]), now)
            .unwrap();
        assert_eq!(whole.payload, text);
        assert_eq!(whole.frame.seq_id, (1 << 60) + 42);
        assert_eq!(whole.frame.log_id, (1 << 61) + 99);
        let other = fragments.take(part("n", "2", "1", b"!"), now).unwrap();
        assert_eq!(other.payload, b"other!");
    }

    #[test]
    fn an_empty_part_counts_as_arrived() {
        let now = Instant::now();
        let mut fragments = Fragments::default();
        assert_eq!(fragments.take(part("m", "2", "0", b""), now), None);
        let whole = fragments.take(part("m", "2", "1", b"all"), now).unwrap();
        assert_eq!(whole.payload, b"all");
    }

    #[test]
    fn parts_that_make_no_sense_are_dropped() {
        let now = Instant::now();
        let mut fragments = Fragments::default();
        for (id, sum, seq) in [
            ("", "1", "0"),
            ("m", "0", "0"),
            ("m", "2", "2"),
            ("m", "1025", "0"),
            ("m", "-1", "0"),
            ("m", "2", "x"),
        ] {
            assert_eq!(fragments.take(part(id, sum, seq, b"x"), now), None);
        }
        assert_eq!(fragments.take(Frame::ping(1), now), None);
        assert!(fragments.0.is_empty());
        // The number of parts cannot change on the way.
        assert_eq!(fragments.take(part("m", "2", "0", b"a"), now), None);
        assert_eq!(fragments.take(part("m", "3", "1", b"b"), now), None);
        assert!(fragments.take(part("m", "2", "1", b"c"), now).is_some());
    }

    #[test]
    fn what_never_completes_is_forgotten() {
        let start = Instant::now();
        let mut fragments = Fragments::default();
        for index in 0..=OPEN_SETS {
            let at = start + Duration::from_millis(index as u64);
            let id = format!("m{index}");
            assert_eq!(fragments.take(part(&id, "2", "0", b"a"), at), None);
        }
        let soon = start + Duration::from_secs(1);
        assert!(fragments.take(part("m0", "2", "1", b"b"), soon).is_none());
        assert!(fragments.take(part("m2", "2", "1", b"b"), soon).is_some());
        // Any frame sweeps, a pong too.
        let late = start + FRAGMENT_LIFE + Duration::from_secs(2);
        fragments.take(Frame::ping(1), late);
        assert!(fragments.0.is_empty());
    }

    #[test]
    fn an_event_beyond_the_limit_is_dropped_whole() {
        let now = Instant::now();
        let mut fragments = Fragments::default();
        let half = vec![b'a'; LARGEST_EVENT / 2 + 1];
        assert_eq!(fragments.take(part("m", "3", "0", &half), now), None);
        assert_eq!(fragments.take(part("m", "3", "1", &half), now), None);
        assert!(fragments.0.is_empty());
    }
}
