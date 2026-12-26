//! Property tests for the revision 10 terminal record codec (ADR-0085 section 2, P0 item 1).

use std::fmt::Debug;

use proptest::collection::vec;
use proptest::num::f64::{NORMAL, POSITIVE, SUBNORMAL};
use proptest::prelude::*;
use proptest::sample::select;
use sigo_records::records::*;
use sigo_types::test_support::PropTier;

const MAX_CURSOR_OFFSET: u64 = (1 << 53) - 1;

/// One record direction, so each property is written once and runs for both.
trait Wire: Clone + Debug + PartialEq + Sized {
    const TYPE_CODES: &'static [u8];
    fn encode_into(&self, out: &mut Vec<u8>) -> Result<(), TerminalRecordError>;
    fn encode(&self) -> Result<Vec<u8>, TerminalRecordError>;
    fn decode(frame: &[u8]) -> Result<Self, TerminalRecordError>;
    fn decoder() -> RecordDecoder<Self>;
    fn push(
        decoder: &mut RecordDecoder<Self>,
        bytes: &[u8],
    ) -> Result<Vec<Self>, TerminalRecordError>;
    fn finish(decoder: &mut RecordDecoder<Self>) -> Result<(), TerminalRecordError>;
}

macro_rules! impl_wire {
    ($record:ty, $codes:expr, $encode_into:ident, $encode:ident, $decode:ident, $decoder:ident) => {
        impl Wire for $record {
            const TYPE_CODES: &'static [u8] = $codes;
            fn encode_into(&self, out: &mut Vec<u8>) -> Result<(), TerminalRecordError> {
                $encode_into(self, out)
            }
            fn encode(&self) -> Result<Vec<u8>, TerminalRecordError> {
                $encode(self)
            }
            fn decode(frame: &[u8]) -> Result<Self, TerminalRecordError> {
                $decode(frame)
            }
            fn decoder() -> RecordDecoder<Self> {
                RecordDecoder::$decoder()
            }
            fn push(
                decoder: &mut RecordDecoder<Self>,
                bytes: &[u8],
            ) -> Result<Vec<Self>, TerminalRecordError> {
                decoder.push(bytes)
            }
            fn finish(decoder: &mut RecordDecoder<Self>) -> Result<(), TerminalRecordError> {
                decoder.finish()
            }
        }
    };
}

impl_wire!(
    UpstreamRecord,
    // 0x10 is retired.
    &[
        0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
        0x11,
    ],
    encode_upstream_into,
    encode_upstream,
    decode_upstream,
    upstream
);
impl_wire!(
    DownstreamRecord,
    &[
        0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x4b, 0x4c, 0x4d,
    ],
    encode_downstream_into,
    encode_downstream,
    decode_downstream,
    downstream
);

fn id() -> impl Strategy<Value = u32> {
    prop_oneof![1 => Just(1), 1 => Just(u32::MAX), 6 => 1..=u32::MAX]
}

fn dimension() -> impl Strategy<Value = u16> {
    prop_oneof![1 => Just(1), 1 => Just(u16::MAX), 6 => 1..=u16::MAX]
}

fn wide_char() -> impl Strategy<Value = char> {
    prop_oneof![
        3 => proptest::char::range('a', 'z'),
        3 => proptest::char::range('\u{4e00}', '\u{9fff}'),
        1 => proptest::char::range('\u{1f300}', '\u{1faff}'),
        1 => any::<char>(),
    ]
}

/// Longest prefix of `chars` whose summed `size` is at most `max`.
fn fit(chars: Vec<char>, max: usize, size: fn(char) -> usize) -> String {
    let mut used = 0;
    chars
        .into_iter()
        .take_while(|ch| {
            used += size(*ch);
            used <= max
        })
        .collect()
}

/// Non-empty text of at most `max_bytes` UTF-8 bytes, including texts that fill the limit.
fn text(max_bytes: usize) -> impl Strategy<Value = String> {
    prop_oneof![
        8 => vec(wide_char(), 1..24).prop_map(move |chars| fit(chars, max_bytes, char::len_utf8)),
        1 => wide_char().prop_map(move |ch| fit(vec![ch; max_bytes], max_bytes, char::len_utf8)),
    ]
}

/// Bytes of length `1..=max`. Long values repeat one byte, so they stay cheap to generate.
fn data(max: usize) -> impl Strategy<Value = Vec<u8>> {
    prop_oneof![
        8 => vec(any::<u8>(), 1..64),
        1 => (any::<u8>(), 1..=max).prop_map(|(byte, len)| vec![byte; len]),
        1 => any::<u8>().prop_map(move |byte| vec![byte; max]),
    ]
}

fn cursor() -> impl Strategy<Value = TerminalResumeCursor> {
    let offset = prop_oneof![
        1 => Just(0),
        1 => Just(MAX_CURSOR_OFFSET),
        6 => 0..=MAX_CURSOR_OFFSET,
    ];
    (text(MAX_STRING_BYTES), offset).prop_map(|(id, offset)| TerminalResumeCursor { id, offset })
}

/// Device names of at most 256 UTF-16 code units, including names that fill the limit.
fn holder_name() -> impl Strategy<Value = String> {
    prop_oneof![
        8 => vec(wide_char(), 0..24).prop_map(|chars| fit(chars, 256, char::len_utf16)),
        1 => wide_char().prop_map(|ch| fit(vec![ch; 256], 256, char::len_utf16)),
    ]
}

fn holder() -> impl Strategy<Value = ControlHolder> {
    prop_oneof![
        Just(ControlHolder::Computer),
        proptest::option::of(holder_name()).prop_map(|name| ControlHolder::Device { name }),
    ]
}

fn reference() -> impl Strategy<Value = TerminalReference> {
    (
        text(MAX_STRING_BYTES),
        text(MAX_STRING_BYTES),
        text(MAX_STRING_BYTES),
    )
        .prop_map(|(environment_id, core_id, address)| TerminalReference {
            environment_id: environment_id.into(),
            core_id: core_id.into(),
            address: address.into(),
        })
}

fn mount_mode() -> impl Strategy<Value = MountMode> {
    prop_oneof![
        Just(MountMode::Standard),
        proptest::option::of(cursor()).prop_map(MountMode::Resume),
    ]
}

fn grid() -> impl Strategy<Value = TerminalGrid> {
    (dimension(), dimension()).prop_map(|(cols, rows)| TerminalGrid { cols, rows })
}

/// A chunk inside an upload as `(data, offset, total)`. About half the chunks end the upload.
fn upload_chunk() -> impl Strategy<Value = (Vec<u8>, u32, u32)> {
    (
        data(TERMINAL_IMAGE_CHUNK_BYTES),
        any::<u32>(),
        any::<u32>(),
        any::<bool>(),
    )
        .prop_map(|(data, before, after, last)| {
            let room = MAX_TERMINAL_IMAGE_BYTES - u32::try_from(data.len()).unwrap();
            let offset = before % (room + 1);
            let remaining = if last { 0 } else { after % (room - offset + 1) };
            let total = offset + u32::try_from(data.len()).unwrap() + remaining;
            (data, offset, total)
        })
}

fn upload_name() -> impl Strategy<Value = String> {
    text(255).prop_filter_map("not a valid upload name", |name| {
        let name: String = name
            .chars()
            .filter(|ch| !ch.is_control() && !matches!(ch, '/' | '\\'))
            .collect();
        (!matches!(name.as_str(), "" | "." | "..")).then_some(name)
    })
}

fn image() -> impl Strategy<Value = UpstreamRecord> {
    let image_type = select(vec![
        TerminalImageType::Png,
        TerminalImageType::Jpeg,
        TerminalImageType::Gif,
        TerminalImageType::Webp,
    ]);
    (
        (id(), id(), id(), id()),
        image_type,
        any::<bool>(),
        upload_chunk(),
    )
        .prop_map(
            |((mount_id, paste_id, epoch, seq), image_type, bracketed, (data, offset, total))| {
                UpstreamRecord::Image {
                    mount_id,
                    paste_id,
                    epoch,
                    seq,
                    image_type,
                    total,
                    offset,
                    last: offset + u32::try_from(data.len()).unwrap() == total,
                    bracketed,
                    data,
                }
            },
        )
}

fn file_upload() -> impl Strategy<Value = UpstreamRecord> {
    let chunk = prop_oneof![1 => Just((Vec::new(), 0, 0)), 6 => upload_chunk()];
    ((id(), id(), id()), upload_name(), chunk).prop_map(
        |((mount_id, paste_id, epoch), name, (data, offset, total))| UpstreamRecord::FileUpload {
            mount_id,
            paste_id,
            epoch,
            total,
            offset,
            name,
            data,
        },
    )
}

fn upstream() -> impl Strategy<Value = UpstreamRecord> {
    let color = || 0..=0x00ff_ffffu32;
    prop_oneof![
        3 => (id(), any::<[u8; 16]>(), any::<bool>(), any::<bool>(), reference(), grid(), mount_mode()).prop_map(
            |(mount_id, client, visible, screen_only, reference, grid, mode)| UpstreamRecord::Mount {
                mount_id,
                client: ClientInstanceId(client),
                visible,
                screen_only,
                reference,
                grid,
                mode,
            }
        ),
        1 => id().prop_map(|mount_id| UpstreamRecord::Unmount { mount_id }),
        1 => (id(), any::<bool>())
            .prop_map(|(mount_id, visible)| UpstreamRecord::Visibility { mount_id, visible }),
        2 => (id(), id(), dimension(), dimension(), any::<bool>()).prop_map(
            |(mount_id, take_id, cols, rows, resume)| UpstreamRecord::Take {
                mount_id,
                take_id,
                cols,
                rows,
                resume,
            }
        ),
        1 => (id(), id(), id(), dimension(), dimension()).prop_map(
            |(mount_id, epoch, seq, cols, rows)| UpstreamRecord::Resize {
                mount_id,
                epoch,
                seq,
                cols,
                rows,
            }
        ),
        2 => (id(), id(), id(), data(MAX_TERMINAL_INPUT_CHUNK_BYTES), any::<bool>()).prop_map(
            |(mount_id, epoch, seq, data, trace)| UpstreamRecord::Input {
                mount_id,
                epoch,
                seq,
                data,
                trace,
            }
        ),
        2 => image(),
        1 => (id(), id())
            .prop_map(|(mount_id, paste_id)| UpstreamRecord::PasteCancel { mount_id, paste_id }),
        1 => any::<u32>()
            .prop_map(|bytes_per_second| UpstreamRecord::Budget { bytes_per_second }),
        1 => (id(), dimension(), dimension()).prop_map(|(mount_id, width, height)| {
            UpstreamRecord::Cell { mount_id, width, height }
        }),
        1 => (id(), id(), id(), data(MAX_TERMINAL_REPLY_BYTES)).prop_map(
            |(mount_id, epoch, seq, data)| UpstreamRecord::Reply { mount_id, epoch, seq, data }
        ),
        2 => file_upload(),
        1 => (id(), color(), color(), color()).prop_map(|(mount_id, fg, bg, cursor)| {
            UpstreamRecord::Colors { mount_id, fg, bg, cursor }
        }),
    ]
}

fn control() -> impl Strategy<Value = DownstreamRecord> {
    let grid = || (dimension(), dimension()).prop_map(|(cols, rows)| TerminalGrid { cols, rows });
    let take = prop_oneof![
        proptest::option::of(grid()).prop_map(|grid| (0, TakeResult::None, grid)),
        (id(), grid()).prop_map(|(take_id, grid)| (take_id, TakeResult::Taken, Some(grid))),
        (
            id(),
            select(vec![TakeResult::Conflict, TakeResult::Unavailable])
        )
            .prop_map(|(take_id, take)| (take_id, take, None)),
    ];
    let owner = prop_oneof![
        Just(ControlOwner::None),
        Just(ControlOwner::SelfOwned),
        (holder(), any::<bool>()).prop_map(|(holder, same_device)| ControlOwner::Other {
            holder,
            same_device,
        }),
    ];
    let viewers = prop_oneof![
        6 => vec(holder(), 0..4),
        1 => holder().prop_map(|holder| vec![holder; MAX_RECORD_VIEWERS]),
    ];
    (id(), id(), take, owner, viewers).prop_map(
        |(mount_id, epoch, (take_id, take, grid), owner, viewers)| DownstreamRecord::Control {
            mount_id,
            epoch,
            take_id,
            take,
            grid,
            owner,
            viewers,
        },
    )
}

fn input_receipt() -> impl Strategy<Value = DownstreamRecord> {
    let result = prop_oneof![
        proptest::option::of(POSITIVE | NORMAL | SUBNORMAL)
            .prop_map(|written_at| InputReceiptResult::Accepted { written_at }),
        select(vec![
            InputRejection::StaleEpoch,
            InputRejection::NotHeld,
            InputRejection::Unavailable,
            InputRejection::Unmounted,
            InputRejection::OutcomeUnknown,
        ])
        .prop_map(|reason| InputReceiptResult::Rejected { reason }),
    ];
    (id(), id(), result).prop_map(|(mount_id, seq, result)| DownstreamRecord::InputReceipt {
        mount_id,
        seq,
        result,
    })
}

fn downstream() -> impl Strategy<Value = DownstreamRecord> {
    let unmount_reason = select(vec![
        UnmountReason::Unmounted,
        UnmountReason::TerminalUnavailable,
        UnmountReason::TerminalEnded,
        UnmountReason::CoreUnavailable,
        UnmountReason::Denied,
        UnmountReason::Limit,
    ]);
    let end_reason = select(vec![
        ChannelEndReason::SessionEnded,
        ChannelEndReason::AccessRevoked,
        ChannelEndReason::CoreChanged,
        ChannelEndReason::Shutdown,
        ChannelEndReason::ProtocolError,
        ChannelEndReason::Backlog,
    ]);
    let paste_result = select(vec![
        PasteResult::Done,
        PasteResult::Rejected,
        PasteResult::Unsupported,
        PasteResult::Invalid,
        PasteResult::Failed,
        PasteResult::PathInvalid,
    ]);
    let upload_status = prop_oneof![
        id().prop_map(|received| FileUploadStatus::Progress { received }),
        text(MAX_TERMINAL_UPLOAD_PATH_BYTES).prop_map(|path| FileUploadStatus::Done { path }),
        Just(FileUploadStatus::Rejected),
        Just(FileUploadStatus::Failed),
        Just(FileUploadStatus::Unsupported),
    ];
    prop_oneof![
        1 => (1..=u16::MAX, id()).prop_map(|(version, max_record_bytes)| {
            DownstreamRecord::Hello { version, max_record_bytes }
        }),
        1 => id().prop_map(|mount_id| DownstreamRecord::Mounted { mount_id }),
        1 => (id(), unmount_reason)
            .prop_map(|(mount_id, reason)| DownstreamRecord::Unmounted { mount_id, reason }),
        2 => (id(), data(MAX_TERMINAL_OUTPUT_CHUNK_BYTES))
            .prop_map(|(mount_id, data)| DownstreamRecord::Output { mount_id, data }),
        1 => (id(), dimension(), dimension())
            .prop_map(|(mount_id, cols, rows)| DownstreamRecord::Size { mount_id, cols, rows }),
        1 => (id(), any::<u32>(), dimension(), dimension()).prop_map(
            |(mount_id, seq, cols, rows)| DownstreamRecord::Moved { mount_id, seq, cols, rows }
        ),
        4 => control(),
        1 => (id(), id(), paste_result).prop_map(|(mount_id, paste_id, result)| {
            DownstreamRecord::Paste { mount_id, paste_id, result }
        }),
        1 => end_reason.prop_map(|reason| DownstreamRecord::End { reason }),
        2 => input_receipt(),
        2 => (id(), id(), upload_status).prop_map(|(mount_id, paste_id, status)| {
            DownstreamRecord::FileUploaded { mount_id, paste_id, status }
        }),
        2 => (id(), cursor(), any::<bool>()).prop_map(|(mount_id, cursor, snapshot)| {
            DownstreamRecord::ResumeStarted { mount_id, cursor, snapshot }
        }),
    ]
}

/// Upstream records the encoder must refuse, most of them after it has already written fields.
fn invalid_upstream() -> impl Strategy<Value = UpstreamRecord> {
    let mount = |grid, mode| {
        (reference(), grid, mode).prop_map(|(reference, grid, mode)| UpstreamRecord::Mount {
            mount_id: 1,
            client: ClientInstanceId([7; 16]),
            visible: true,
            screen_only: false,
            reference,
            grid,
            mode,
        })
    };
    let oversized_address = (reference(), wide_char()).prop_map(|(mut reference, ch)| {
        reference.address = ch.to_string().repeat(MAX_STRING_BYTES + 1).into();
        UpstreamRecord::Mount {
            mount_id: 1,
            client: ClientInstanceId([7; 16]),
            visible: true,
            screen_only: false,
            reference,
            grid: TerminalGrid { cols: 80, rows: 24 },
            mode: MountMode::Standard,
        }
    });
    let unsafe_offset = (MAX_CURSOR_OFFSET + 1..=u64::MAX).prop_map(|offset| {
        MountMode::Resume(Some(TerminalResumeCursor {
            id: "cursor".to_owned(),
            offset,
        }))
    });
    let empty_grid = dimension()
        .prop_map(|cols| TerminalGrid { cols, rows: 0 })
        .boxed();
    prop_oneof![
        oversized_address,
        mount(grid().boxed(), unsafe_offset.boxed()),
        mount(empty_grid, mount_mode().boxed()),
        (1..64usize).prop_map(|extra| UpstreamRecord::Input {
            mount_id: 1,
            epoch: 1,
            seq: 1,
            data: vec![0; MAX_TERMINAL_INPUT_CHUNK_BYTES + extra],
            trace: false,
        }),
        Just(UpstreamRecord::Unmount { mount_id: 0 }),
    ]
}

/// Downstream records the encoder must refuse, most of them after it has already written fields.
fn invalid_downstream() -> impl Strategy<Value = DownstreamRecord> {
    let long_name = wide_char().prop_map(|ch| ControlHolder::Device {
        name: Some(ch.to_string().repeat(257)),
    });
    let bad_time = select(vec![0.0, -1.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY]);
    prop_oneof![
        (vec(holder(), 0..4), long_name).prop_map(|(mut viewers, long_name)| {
            viewers.push(long_name);
            DownstreamRecord::Control {
                mount_id: 1,
                epoch: 1,
                take_id: 0,
                take: TakeResult::None,
                grid: None,
                owner: ControlOwner::None,
                viewers,
            }
        }),
        // A granted take without a grid, a refused take with one, and an empty grid.
        select(vec![
            (TakeResult::Taken, None),
            (TakeResult::Conflict, Some((80, 24))),
            (TakeResult::Unavailable, Some((80, 24))),
            (TakeResult::Taken, Some((0, 24))),
            (TakeResult::Taken, Some((80, 0))),
        ])
        .prop_map(|(take, grid)| DownstreamRecord::Control {
            mount_id: 1,
            epoch: 1,
            take_id: 1,
            take,
            grid: grid.map(|(cols, rows)| TerminalGrid { cols, rows }),
            owner: ControlOwner::SelfOwned,
            viewers: Vec::new(),
        }),
        bad_time.prop_map(|written_at| DownstreamRecord::InputReceipt {
            mount_id: 1,
            seq: 1,
            result: InputReceiptResult::Accepted {
                written_at: Some(written_at),
            },
        }),
        (1..64usize).prop_map(|extra| DownstreamRecord::FileUploaded {
            mount_id: 1,
            paste_id: 1,
            status: FileUploadStatus::Done {
                path: "p".repeat(MAX_TERMINAL_UPLOAD_PATH_BYTES + extra),
            },
        }),
        (MAX_CURSOR_OFFSET + 1..=u64::MAX).prop_map(|offset| DownstreamRecord::ResumeStarted {
            mount_id: 1,
            cursor: TerminalResumeCursor {
                id: "cursor".to_owned(),
                offset,
            },
            snapshot: false,
        }),
        Just(DownstreamRecord::Mounted { mount_id: 0 }),
    ]
}

fn frame_of(body: &[u8]) -> Vec<u8> {
    let mut frame = (u32::try_from(body.len()).unwrap()).to_le_bytes().to_vec();
    frame.extend_from_slice(body);
    frame
}

/// Length-delimited frames: mostly valid records, with some malformed bodies and lengths.
fn frames<T: Wire>(records: impl Strategy<Value = T>) -> impl Strategy<Value = Vec<Vec<u8>>> {
    let frame = prop_oneof![
        12 => records.prop_map(|record| record.encode().unwrap()),
        1 => vec(any::<u8>(), 1..32).prop_map(|body| frame_of(&body)),
        1 => Just(frame_of(&[])),
        1 => (u32::try_from(MAX_TERMINAL_RECORD_BYTES).unwrap() + 1..=u32::MAX)
            .prop_map(|len| len.to_le_bytes().to_vec()),
    ];
    vec(frame, 1..6)
}

/// Chunk sizes, repeated until the stream ends.
fn chunk_sizes() -> impl Strategy<Value = Vec<usize>> {
    prop_oneof![
        1 => Just(vec![1]),
        2 => vec(1..16usize, 1..8),
        2 => vec(1..100_000usize, 1..8),
    ]
}

/// Arbitrary bytes, and frames with a plausible header so decoding gets past the length and type.
fn hostile_bytes<T: Wire>(records: impl Strategy<Value = T>) -> impl Strategy<Value = Vec<u8>> {
    let typed_body =
        (select(T::TYPE_CODES), vec(any::<u8>(), 0..80)).prop_map(|(code, mut body)| {
            body.insert(0, code);
            frame_of(&body)
        });
    let mutated = (
        records.prop_map(|record| record.encode().unwrap()),
        any::<proptest::sample::Index>(),
        any::<u8>(),
    )
        .prop_map(|(mut frame, at, byte)| {
            // Mutations concentrate on the header and fixed fields, not on bulk data.
            let at = at.index(frame.len().min(48));
            frame[at] = byte;
            frame
        });
    prop_oneof![vec(any::<u8>(), 0..128), typed_body, mutated]
}

fn check_round_trip<T: Wire>(record: &T) -> Result<(), TestCaseError> {
    let frame = record.encode().unwrap();
    prop_assert_eq!(&T::decode(&frame).unwrap(), record);
    Ok(())
}

/// The whole-frame decoder is the oracle: the stream must yield the same records, or stop at the
/// same first error, however its bytes are split.
fn check_chunk_invariance<T: Wire>(
    frames: &[Vec<u8>],
    sizes: &[usize],
) -> Result<(), TestCaseError> {
    let mut expected = Vec::new();
    let mut expected_error = None;
    for frame in frames {
        match T::decode(frame) {
            Ok(record) => expected.push(record),
            Err(error) => {
                expected_error = Some(error);
                break;
            }
        }
    }

    let stream = frames.concat();
    for sizes in [sizes, &[stream.len()]] {
        let mut decoder = T::decoder();
        let mut records = Vec::new();
        let mut error = None;
        let mut rest = stream.as_slice();
        for size in sizes.iter().cycle() {
            if rest.is_empty() {
                break;
            }
            let (chunk, tail) = rest.split_at((*size).min(rest.len()));
            rest = tail;
            match T::push(&mut decoder, chunk) {
                Ok(batch) => records.extend(batch),
                Err(failure) => {
                    error = Some(failure);
                    break;
                }
            }
        }
        prop_assert_eq!(&error, &expected_error);
        if error.is_none() {
            prop_assert_eq!(&records, &expected);
            prop_assert_eq!(T::finish(&mut decoder), Ok(()));
        } else {
            // A failed push drops the records decoded earlier in the same chunk.
            prop_assert!(expected.starts_with(&records));
        }
    }
    Ok(())
}

fn check_failed_encode<T: Wire>(record: &T, prefix: &[u8]) -> Result<(), TestCaseError> {
    let mut out = prefix.to_vec();
    prop_assert!(record.encode_into(&mut out).is_err());
    prop_assert_eq!(out, prefix);
    Ok(())
}

fn check_hostile<T: Wire>(bytes: &[u8], valid: &T) -> Result<(), TestCaseError> {
    if let Ok(record) = T::decode(bytes) {
        // Whatever the decoder accepts, the encoder accepts too.
        check_round_trip(&record)?;
    }
    let mut decoder = T::decoder();
    let failure = T::push(&mut decoder, bytes)
        .err()
        .or_else(|| T::finish(&mut decoder).err());
    if let Some(failure) = failure {
        let frame = valid.encode().unwrap();
        for _ in 0..2 {
            prop_assert_eq!(T::push(&mut decoder, &frame), Err(failure.clone()));
            prop_assert_eq!(T::finish(&mut decoder), Err(failure.clone()));
        }
    }
    Ok(())
}

fn code_of<T>(result: Result<T, TerminalRecordError>) -> Option<RecordFailureCode> {
    result.err().map(|error| error.code)
}

/// Damages one valid frame in four known ways and checks the failure code of each.
fn check_classification<T: Wire>(
    record: &T,
    cut: proptest::sample::Index,
    oversize: u32,
    code: u8,
) -> Result<(), TestCaseError> {
    let frame = record.encode().unwrap();

    let cut = cut.index(frame.len());
    prop_assert_eq!(
        code_of(T::decode(&frame[..cut])),
        Some(RecordFailureCode::Truncated)
    );
    if cut > 0 {
        let mut decoder = T::decoder();
        prop_assert_eq!(T::push(&mut decoder, &frame[..cut]), Ok(Vec::new()));
        prop_assert_eq!(
            code_of(T::finish(&mut decoder)),
            Some(RecordFailureCode::Truncated)
        );
    }

    let mut too_large = frame.clone();
    too_large[..4].copy_from_slice(&oversize.to_le_bytes());
    prop_assert_eq!(
        code_of(T::decode(&too_large)),
        Some(RecordFailureCode::TooLarge)
    );

    if !T::TYPE_CODES.contains(&code) {
        let mut unknown = frame.clone();
        unknown[4] = code;
        prop_assert_eq!(
            code_of(T::decode(&unknown)),
            Some(RecordFailureCode::UnknownType)
        );
    }

    let mut trailing = frame;
    trailing.push(0);
    prop_assert_eq!(
        code_of(T::decode(&trailing)),
        Some(RecordFailureCode::OutOfRange)
    );
    Ok(())
}

/// Every unassigned type code fails as unknown, and no assigned one does, whatever
/// follows the code. A new record type changes `TYPE_CODES` with it.
fn check_type_codes<T: Wire>() {
    for code in 0..=u8::MAX {
        let unknown =
            code_of(T::decode(&frame_of(&[code]))) == Some(RecordFailureCode::UnknownType);
        assert_eq!(unknown, !T::TYPE_CODES.contains(&code), "code {code:#04x}");
    }
}

#[test]
fn only_unassigned_type_codes_are_unknown() {
    check_type_codes::<UpstreamRecord>();
    check_type_codes::<DownstreamRecord>();
}

/// Seed `d27632bc`: 0x4d has been `Moved` since records revision 9, so on a `Hello` body it is a
/// record that ends too early, not an unknown type.
#[test]
fn a_moved_code_on_a_hello_body_is_truncated() {
    let hello = DownstreamRecord::Hello {
        version: 1,
        max_record_bytes: 1,
    };
    let mut frame = encode_downstream(&hello).unwrap();
    frame[4] = 0x4d;
    assert_eq!(
        code_of(decode_downstream(&frame)),
        Some(RecordFailureCode::Truncated)
    );
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Unit))]

    #[test]
    fn prop_upstream_round_trip(record in upstream()) {
        check_round_trip(&record)?;
    }

    #[test]
    fn prop_downstream_round_trip(record in downstream()) {
        check_round_trip(&record)?;
    }

    #[test]
    fn prop_upstream_decoding_ignores_chunk_boundaries(
        frames in frames(upstream()),
        sizes in chunk_sizes(),
    ) {
        check_chunk_invariance::<UpstreamRecord>(&frames, &sizes)?;
    }

    #[test]
    fn prop_downstream_decoding_ignores_chunk_boundaries(
        frames in frames(downstream()),
        sizes in chunk_sizes(),
    ) {
        check_chunk_invariance::<DownstreamRecord>(&frames, &sizes)?;
    }

    #[test]
    fn prop_output_slices_match_the_joined_output(
        mount_id in id(),
        data in data(MAX_TERMINAL_OUTPUT_CHUNK_BYTES),
        split in any::<proptest::sample::Index>(),
        prefix in vec(any::<u8>(), 0..16),
    ) {
        let (first, second) = data.split_at(split.index(data.len() + 1));
        let mut sliced = prefix.clone();
        encode_downstream_output_slices_into(mount_id, first, second, &mut sliced).unwrap();
        let joined = DownstreamRecord::Output { mount_id, data: [first, second].concat() };
        prop_assert_eq!(sliced, [prefix, encode_downstream(&joined).unwrap()].concat());
    }

    #[test]
    fn prop_failed_upstream_encode_restores_the_buffer(
        record in invalid_upstream(),
        prefix in vec(any::<u8>(), 0..64),
    ) {
        check_failed_encode(&record, &prefix)?;
    }

    #[test]
    fn prop_failed_downstream_encode_restores_the_buffer(
        record in invalid_downstream(),
        prefix in vec(any::<u8>(), 0..64),
    ) {
        check_failed_encode(&record, &prefix)?;
    }

    #[test]
    fn prop_failed_output_slices_encode_restores_the_buffer(
        extra in 1..64usize,
        split in 0..=MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
        prefix in vec(any::<u8>(), 0..64),
    ) {
        let data = vec![0; MAX_TERMINAL_OUTPUT_CHUNK_BYTES + extra];
        let (first, second) = data.split_at(split);
        for (mount_id, first, second) in [(1, first, second), (0, &b"a"[..], &b"b"[..]), (1, &[], &[])] {
            let mut out = prefix.clone();
            prop_assert!(
                encode_downstream_output_slices_into(mount_id, first, second, &mut out).is_err()
            );
            prop_assert_eq!(&out, &prefix);
        }
    }

    #[test]
    fn prop_hostile_upstream_bytes_fail_cleanly_and_permanently(
        bytes in hostile_bytes(upstream()),
        valid in upstream(),
    ) {
        check_hostile(&bytes, &valid)?;
    }

    #[test]
    fn prop_hostile_downstream_bytes_fail_cleanly_and_permanently(
        bytes in hostile_bytes(downstream()),
        valid in downstream(),
    ) {
        check_hostile(&bytes, &valid)?;
    }

    #[test]
    fn prop_damaged_upstream_frames_report_the_matching_code(
        record in upstream(),
        cut in any::<proptest::sample::Index>(),
        oversize in u32::try_from(MAX_TERMINAL_RECORD_BYTES).unwrap() + 1..=u32::MAX,
        code in any::<u8>(),
    ) {
        check_classification(&record, cut, oversize, code)?;
    }

    #[test]
    fn prop_damaged_downstream_frames_report_the_matching_code(
        record in downstream(),
        cut in any::<proptest::sample::Index>(),
        oversize in u32::try_from(MAX_TERMINAL_RECORD_BYTES).unwrap() + 1..=u32::MAX,
        code in any::<u8>(),
    ) {
        check_classification(&record, cut, oversize, code)?;
    }
}
