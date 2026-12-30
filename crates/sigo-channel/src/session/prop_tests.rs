//! Mux session simulations (ADR-0085 section 2, P0 item 2).
//!
//! They live here because byte conservation is only visible in the private session state. Both
//! sessions run on one paused-time runtime, so a schedule replays exactly from its seed.

use std::future::poll_fn;
use std::pin::Pin;
use std::task::Poll;

use proptest::collection::vec;
use proptest::prelude::*;
use proptest::sample::{Index, select};
use sigo_types::test_support::PropTier;
use tokio::sync::Semaphore;
use tokio::task::JoinHandle;

use super::*;
use crate::carrier::{CarrierReceiver, CarrierSender};

const WINDOW: usize = 256 * 1024;
const THRESHOLD: usize = 128 * 1024;
const OPEN_GATE: usize = 1 << 30;

// --- Carrier with explicit backpressure and delivery ---

/// Protocol rules checked on every frame as it enters the wire. Carrier tasks cannot fail a test,
/// so violations are collected.
#[derive(Default)]
struct WireAudit {
    latest_open: [u32; 2],
    /// DATA bytes charged and not yet credited, by sender and stream.
    charged: HashMap<(usize, u32), usize>,
    finished: std::collections::HashSet<(usize, u32)>,
    violations: Vec<String>,
}

impl WireAudit {
    fn record(&mut self, from: usize, frame: &[u8]) {
        let id = u32::from_be_bytes([frame[1], frame[2], frame[3], frame[4]]);
        let payload = &frame[5..];
        let mut rules = vec![("frame fits the 16 KiB quantum", frame.len() <= 16 * 1024)];
        match frame[0] {
            FRAME_OPEN => {
                rules.push(("stream ID parity", id % 2 == [1, 0][from]));
                rules.push(("stream IDs increase", id > self.latest_open[from]));
                self.latest_open[from] = id;
            }
            FRAME_DATA => {
                let charged = self.charged.entry((from, id)).or_default();
                *charged += payload.len();
                rules.push(("DATA stays inside the credit window", *charged <= WINDOW));
                let open = !self.finished.contains(&(from, id));
                rules.push(("no DATA after CLOSE or RESET", open));
            }
            FRAME_CREDIT => {
                let amount = u32::from_be_bytes([payload[1], payload[2], payload[3], payload[4]]);
                let amount = amount as usize;
                let charged = self.charged.entry((1 - from, id)).or_default();
                rules.push((
                    "CREDIT returns charged bytes",
                    amount > 0 && amount <= *charged,
                ));
                *charged = charged.saturating_sub(amount);
                if payload[0] == 1 {
                    rules.push(("complete CREDIT restores the window", *charged == 0));
                } else {
                    rules.push((
                        "partial CREDIT waits for the threshold",
                        amount >= THRESHOLD,
                    ));
                }
            }
            FRAME_CLOSE | FRAME_RESET => {
                self.finished.insert((from, id));
            }
            other => rules.push(("known frame type", other == FRAME_OPEN)),
        }
        for (rule, holds) in rules {
            if !holds {
                self.violations
                    .push(format!("{rule}: side {from}, stream {id}"));
            }
        }
    }
}

struct GatedSender {
    side: usize,
    gate: Arc<Semaphore>,
    audit: Arc<Mutex<WireAudit>>,
    tx: mpsc::UnboundedSender<Vec<u8>>,
}

impl CarrierSender for GatedSender {
    fn max_frame_size(&self) -> usize {
        64 * 1024
    }

    fn send(&mut self, frame: Vec<u8>) -> BoxFuture<'_, Result<(), MuxError>> {
        Box::pin(async move {
            self.gate.acquire().await.unwrap().forget();
            self.audit.lock().unwrap().record(self.side, &frame);
            let _ = self.tx.send(frame);
            Ok(())
        })
    }
}

struct GatedReceiver {
    gate: Arc<Semaphore>,
    rx: mpsc::UnboundedReceiver<Vec<u8>>,
}

impl CarrierReceiver for GatedReceiver {
    fn recv(&mut self) -> BoxFuture<'_, Result<Vec<u8>, MuxError>> {
        Box::pin(async move {
            let closed = || MuxError::SessionClosed("carrier closed".into());
            let frame = self.rx.recv().await.ok_or_else(closed)?;
            self.gate.acquire().await.unwrap().forget();
            Ok(frame)
        })
    }
}

/// How many frames each side may still write to the carrier and read from it.
#[derive(Clone)]
struct Gates {
    write: Arc<Semaphore>,
    deliver: Arc<Semaphore>,
}

impl Gates {
    fn new(permits: usize) -> Self {
        Self {
            write: Arc::new(Semaphore::new(permits)),
            deliver: Arc::new(Semaphore::new(permits)),
        }
    }
}

fn gated_pair(
    permits: usize,
    frame_size: usize,
) -> ([CarrierParts; 2], [Gates; 2], Arc<Mutex<WireAudit>>) {
    let audit = Arc::new(Mutex::new(WireAudit::default()));
    let gates = [Gates::new(permits), Gates::new(permits)];
    let (tx0, rx1) = mpsc::unbounded_channel();
    let (tx1, rx0) = mpsc::unbounded_channel();
    let carrier = |side: usize, tx, rx| {
        let sender = GatedSender {
            side,
            gate: Arc::clone(&gates[side].write),
            audit: Arc::clone(&audit),
            tx,
        };
        let receiver = GatedReceiver {
            gate: Arc::clone(&gates[side].deliver),
            rx,
        };
        CarrierParts::new(
            frame_size,
            Box::new(sender),
            Box::new(receiver),
            CarrierCloser::new(),
        )
        .unwrap()
    };
    let carriers = [carrier(0, tx0, rx0), carrier(1, tx1, rx1)];
    (carriers, gates, audit)
}

fn local_pair(
    permits: usize,
    frame_size: usize,
    options: SessionOptions,
) -> ([MuxSession; 2], [Gates; 2], Arc<Mutex<WireAudit>>) {
    let ([initiator, responder], gates, audit) = gated_pair(permits, frame_size);
    let sessions = [
        MuxSession::open_local(initiator, SessionRole::Initiator, options.clone()),
        MuxSession::open_local(responder, SessionRole::Responder, options),
    ];
    (sessions, gates, audit)
}

#[tokio::test]
async fn resetting_unopened_streams_releases_their_pending_frames() {
    let ([client, host], _, _) = local_pair(0, 1024, SessionOptions::default());
    for _ in 0..MAX_STREAMS * 2 {
        client
            .open_stream(&StreamOptions::new(StreamPriority::Bulk))
            .unwrap()
            .reset();
    }
    assert_eq!(client.active_stream_count(), 0);
    assert_eq!(client.inner.state.lock_unpoisoned().openings.len(), 0);
    client.close("test complete");
    host.close("test complete");
}

fn simulate<T>(future: impl Future<Output = T>) -> T {
    tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .start_paused(true)
        .build()
        .unwrap()
        .block_on(future)
}

/// Returns once every task waits for something: paused time only advances when the runtime is idle.
async fn settle() {
    tokio::time::sleep(Duration::from_millis(1)).await;
}

async fn poll_once<F: Future + ?Sized>(mut future: Pin<&mut F>) -> Poll<F::Output> {
    poll_fn(|cx| Poll::Ready(future.as_mut().poll(cx))).await
}

// --- State invariants ---

fn check_state(session: &MuxSession) -> Result<(), TestCaseError> {
    let state = session.inner.state.lock().unwrap();
    let reserved: usize = state
        .streams
        .values()
        .map(|stream| {
            stream
                .outgoing
                .as_ref()
                .map_or(0, |message| message.reserved)
                + stream
                    .incoming
                    .as_ref()
                    .map_or(0, |message| message.reserved)
        })
        .sum();
    prop_assert_eq!(
        state.buffered_bytes,
        reserved,
        "buffered bytes are conserved"
    );
    prop_assert!(state.buffered_bytes <= 128 * 1024 * 1024);
    prop_assert!(state.streams.len() <= 128);
    let mut order = state.stream_order.clone();
    let mut ids: Vec<u32> = state.streams.keys().copied().collect();
    order.sort_unstable();
    ids.sort_unstable();
    prop_assert_eq!(order, ids, "every stream is scheduled exactly once");
    for stream in state.streams.values() {
        prop_assert!(stream.outgoing_credit <= WINDOW && stream.incoming_credit <= WINDOW);
    }
    Ok(())
}

fn check_released(session: &MuxSession) -> Result<(), TestCaseError> {
    let state = session.inner.state.lock().unwrap();
    prop_assert_eq!(state.streams.keys().collect::<Vec<_>>(), Vec::<&u32>::new());
    prop_assert_eq!(state.buffered_bytes, 0);
    prop_assert!(state.stream_order.is_empty() && state.openings.is_empty());
    prop_assert!(state.control.is_empty());
    Ok(())
}

fn check_alive(session: &MuxSession) -> Result<(), TestCaseError> {
    prop_assert_eq!(session.inner.state.lock().unwrap().failure.clone(), None);
    Ok(())
}

// --- Schedules of two well-behaved peers ---

#[derive(Debug, Clone)]
struct Message {
    seed: u8,
    len: usize,
}

impl Message {
    fn bytes(&self) -> Vec<u8> {
        (0..self.len)
            .map(|index| u8::try_from(index % 251).unwrap() ^ self.seed)
            .collect()
    }
}

fn message() -> impl Strategy<Value = Message> {
    let len = prop_oneof![
        1 => Just(0),
        4 => 1_usize..3_000,
        2 => 16_000_usize..60_000,
        1 => WINDOW - 12..WINDOW + 4,
        1 => WINDOW..3 * WINDOW,
    ];
    (any::<u8>(), len).prop_map(|(seed, len)| Message { seed, len })
}

fn options() -> impl Strategy<Value = StreamOptions> {
    (
        select(vec![
            StreamPriority::Control,
            StreamPriority::InteractiveTerminal,
            StreamPriority::Metadata,
            StreamPriority::BackgroundTerminal,
            StreamPriority::Bulk,
        ]),
        any::<bool>(),
    )
        .prop_map(|(priority, compressible)| {
            StreamOptions::new(priority).with_compressible(compressible && !priority.is_terminal())
        })
}

#[derive(Debug, Clone)]
enum Op {
    Open(StreamOptions),
    Send(Index, Message, bool),
    /// Consume one message, which also grants credit.
    Recv(Index),
    Close(Index),
    Reset(Index),
    /// Let the carrier accept frames from this side.
    Write(usize),
    /// Deliver frames to this side.
    Deliver(usize),
    Yield,
    Settle,
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        3 => options().prop_map(Op::Open),
        6 => (any::<Index>(), message(), any::<bool>())
            .prop_map(|(at, message, background)| Op::Send(at, message, background)),
        5 => any::<Index>().prop_map(Op::Recv),
        1 => any::<Index>().prop_map(Op::Close),
        1 => any::<Index>().prop_map(Op::Reset),
        3 => (1_usize..24).prop_map(Op::Write),
        3 => (1_usize..24).prop_map(Op::Deliver),
        2 => Just(Op::Yield),
        2 => Just(Op::Settle),
    ]
}

#[derive(Default)]
struct Inbox {
    messages: Vec<Vec<u8>>,
    end: Option<Result<(), MuxError>>,
}

/// One side of a stream and what the application did with it.
struct Endpoint {
    stream: Arc<MuxStream>,
    admitted: Vec<Vec<u8>>,
    sends: Vec<JoinHandle<Result<(), MuxError>>>,
    inbox: Arc<Mutex<Inbox>>,
    reader: Option<JoinHandle<()>>,
    closed: bool,
    reset: bool,
}

impl Endpoint {
    fn new(stream: MuxStream) -> Self {
        Self {
            stream: Arc::new(stream),
            admitted: Vec::new(),
            sends: Vec::new(),
            inbox: Arc::default(),
            reader: None,
            closed: false,
            reset: false,
        }
    }

    async fn send(&mut self, message: &Message, background: bool) -> Result<(), TestCaseError> {
        let bytes = message.bytes();
        let stream = Arc::clone(&self.stream);
        let copy = bytes.clone();
        let mut send = Box::pin(async move { stream.send_with_options(copy, background).await });
        match poll_once(send.as_mut()).await {
            Poll::Pending => {
                prop_assert!(!self.closed && !self.reset);
                self.admitted.push(bytes);
                self.sends.push(tokio::spawn(send));
            }
            Poll::Ready(Err(MuxError::StreamCannotSend)) => {
                let busy = self.sends.last().is_some_and(|send| !send.is_finished());
                prop_assert!(self.closed || busy);
            }
            // The stream was reset by either side, or it retired after CLOSE.
            Poll::Ready(result) => {
                prop_assert_eq!(result, Err(MuxError::StreamReset));
                prop_assert!(self.closed || self.stream.is_cancelled());
            }
        }
        Ok(())
    }

    /// Reads one message, or everything up to the end of the stream.
    fn read(&mut self, all: bool) {
        let running = self
            .reader
            .as_ref()
            .is_some_and(|reader| !reader.is_finished());
        if (running && !all) || self.inbox.lock().unwrap().end.is_some() {
            return;
        }
        let previous = self.reader.take();
        let stream = Arc::clone(&self.stream);
        let inbox = Arc::clone(&self.inbox);
        self.reader = Some(tokio::spawn(async move {
            if let Some(previous) = previous {
                previous.await.unwrap();
            }
            while inbox.lock().unwrap().end.is_none() {
                let result = stream.recv().await;
                let mut inbox = inbox.lock().unwrap();
                match result {
                    Ok(Some(message)) => inbox.messages.push(message),
                    Ok(None) => inbox.end = Some(Ok(())),
                    Err(error) => inbox.end = Some(Err(error)),
                }
                if !all {
                    break;
                }
            }
        }));
    }
}

struct Peer {
    session: MuxSession,
    gates: Gates,
    next_id: u32,
    endpoints: Vec<Endpoint>,
}

impl Peer {
    async fn accept(&mut self) {
        while let Poll::Ready(Some(stream)) =
            poll_once(std::pin::pin!(self.session.accept_stream())).await
        {
            self.endpoints.push(Endpoint::new(stream));
        }
    }

    fn pick(&mut self, at: Index) -> Option<&mut Endpoint> {
        let count = self.endpoints.len();
        (count > 0).then(|| &mut self.endpoints[at.index(count)])
    }

    async fn run(&mut self, op: Op) -> Result<(), TestCaseError> {
        match op {
            Op::Open(options) => {
                let stream = self.session.open_stream(&options).unwrap();
                prop_assert_eq!(stream.id(), self.next_id);
                self.next_id += 2;
                self.endpoints.push(Endpoint::new(stream));
            }
            Op::Send(at, message, background) => {
                if let Some(endpoint) = self.pick(at) {
                    endpoint.send(&message, background).await?;
                }
            }
            Op::Recv(at) => {
                if let Some(endpoint) = self.pick(at) {
                    endpoint.read(false);
                }
            }
            Op::Close(at) => {
                if let Some(endpoint) = self.pick(at) {
                    endpoint.stream.close();
                    endpoint.closed = true;
                }
            }
            Op::Reset(at) => {
                if let Some(endpoint) = self.pick(at) {
                    endpoint.stream.reset();
                    endpoint.reset = true;
                }
            }
            Op::Write(frames) => self.gates.write.add_permits(frames),
            Op::Deliver(frames) => self.gates.deliver.add_permits(frames),
            Op::Yield => tokio::task::yield_now().await,
            Op::Settle => settle().await,
        }
        Ok(())
    }
}

fn check_delivery(from: &mut Endpoint, to: Option<&Endpoint>) -> Result<(), TestCaseError> {
    let id = from.stream.id();
    let reset = from.reset || to.is_none_or(|to| to.reset);
    let Some(to) = to else {
        prop_assert!(from.reset, "stream {} never reached the peer", id);
        return Ok(());
    };
    let inbox = to.inbox.lock().unwrap();
    if reset {
        prop_assert!(from.admitted.starts_with(&inbox.messages), "stream {}", id);
    } else {
        prop_assert!(
            from.admitted == inbox.messages,
            "stream {} lost or changed data",
            id
        );
        prop_assert_eq!(&inbox.end, &Some(Ok(())));
    }
    Ok(())
}

async fn run_schedule(ops: Vec<(usize, Op)>, frame_size: usize) -> Result<(), TestCaseError> {
    let (sessions, gates, audit) = local_pair(0, frame_size, SessionOptions::default());
    let mut next_id = 0;
    let mut peers = sessions.into_iter().zip(gates).map(|(session, gates)| {
        next_id += 1;
        Peer {
            session,
            gates,
            next_id,
            endpoints: Vec::new(),
        }
    });
    let mut peers = [peers.next().unwrap(), peers.next().unwrap()];

    for (side, op) in ops {
        peers[side].run(op).await?;
        for peer in &mut peers {
            peer.accept().await;
            check_state(&peer.session)?;
        }
    }

    // Once the carrier flows and the applications read, every admitted message must arrive.
    for peer in &peers {
        peer.gates.write.add_permits(OPEN_GATE);
        peer.gates.deliver.add_permits(OPEN_GATE);
    }
    settle().await;
    for peer in &mut peers {
        peer.accept().await;
        peer.endpoints
            .iter_mut()
            .for_each(|endpoint| endpoint.read(true));
    }
    settle().await;
    for peer in &mut peers {
        check_alive(&peer.session)?;
        check_state(&peer.session)?;
        for endpoint in &mut peer.endpoints {
            let id = endpoint.stream.id();
            for send in endpoint.sends.drain(..) {
                prop_assert!(send.is_finished(), "stream {} is deadlocked", id);
                let result = send.await.unwrap();
                prop_assert!(result.is_ok() || endpoint.stream.is_cancelled());
            }
            endpoint.stream.close();
        }
    }
    settle().await;

    let [initiator, responder] = &mut peers;
    for (from, to) in [(0, 1), (1, 0)] {
        let (from, to) = if (from, to) == (0, 1) {
            (&mut *initiator, &*responder)
        } else {
            (&mut *responder, &*initiator)
        };
        for endpoint in &mut from.endpoints {
            let id = endpoint.stream.id();
            let peer = to.endpoints.iter().find(|peer| peer.stream.id() == id);
            check_delivery(endpoint, peer)?;
            let finished = poll_once(std::pin::pin!(endpoint.stream.finished())).await;
            prop_assert!(finished.is_ready(), "stream {} did not finish", id);
        }
    }
    for peer in &peers {
        check_alive(&peer.session)?;
        check_released(&peer.session)?;
    }
    prop_assert_eq!(&audit.lock().unwrap().violations, &Vec::<String>::new());
    Ok(())
}

// --- One session against a hostile peer ---

#[derive(Debug, Clone)]
enum PeerStep {
    Open(Vec<u8>),
    /// A complete message in one DATA frame.
    Message(Index, usize),
    /// A START chunk with free lengths. No payload backs them.
    Announce {
        at: Index,
        compressed: bool,
        original: u32,
        wire: u32,
    },
    Data(Index, u8, Vec<u8>),
    Credit(Index, u8, u32),
    Close(Index),
    Reset(Index),
    Raw(Vec<u8>),
    /// The local application acts on a stream.
    Local(Op),
}

fn peer_step() -> impl Strategy<Value = PeerStep> {
    let length = || {
        prop_oneof![
            3 => 0_u32..5_000,
            2 => select(vec![(64 << 20) - 1, 64 << 20, (64 << 20) + 1, u32::MAX]),
        ]
    };
    let open = prop_oneof![
        6 => (0_u8..5).prop_map(|priority| vec![priority, 0]),
        2 => select(vec![0_u8, 2, 4]).prop_map(|priority| vec![priority, 1]),
        1 => vec(any::<u8>(), 0..6),
    ];
    let amount = prop_oneof![
        1_u32..3_000,
        Just(u32::try_from(WINDOW).unwrap()),
        any::<u32>()
    ];
    prop_oneof![
        6 => open.prop_map(PeerStep::Open),
        6 => (any::<Index>(), 0_usize..3_000).prop_map(|(at, len)| PeerStep::Message(at, len)),
        3 => (any::<Index>(), any::<bool>(), length(), length()).prop_map(
            |(at, compressed, original, wire)| {
                let wire = if compressed { wire } else { original };
                PeerStep::Announce { at, compressed, original, wire }
            },
        ),
        1 => (any::<Index>(), 0_u8..9, vec(any::<u8>(), 0..24))
            .prop_map(|(at, flags, bytes)| PeerStep::Data(at, flags, bytes)),
        2 => (any::<Index>(), 0_u8..3, amount)
            .prop_map(|(at, complete, amount)| PeerStep::Credit(at, complete, amount)),
        2 => any::<Index>().prop_map(PeerStep::Close),
        3 => any::<Index>().prop_map(PeerStep::Reset),
        1 => vec(any::<u8>(), 0..24).prop_map(PeerStep::Raw),
        8 => op().prop_map(PeerStep::Local),
    ]
}

fn hostile_frame(step: PeerStep, opened: &mut u32) -> Vec<u8> {
    let data = |id, flags: u8, original: u32, wire: u32, chunk: &[u8]| {
        let header = [
            &[flags][..],
            &original.to_be_bytes(),
            &wire.to_be_bytes(),
            chunk,
        ]
        .concat();
        encode_mux_frame(FRAME_DATA, id, &header)
    };
    // Includes 0 and the next unopened stream, and local even IDs.
    let pick = |at: &Index| u32::try_from(at.index(*opened as usize * 2 + 2)).unwrap();
    let odd = |at: &Index| u32::try_from(at.index((*opened).max(1) as usize)).unwrap() * 2 + 1;
    match step {
        PeerStep::Open(payload) => {
            *opened += 1;
            encode_mux_frame(FRAME_OPEN, *opened * 2 - 1, &payload)
        }
        PeerStep::Message(at, len) => data(
            odd(&at),
            DATA_START | DATA_END,
            u32::try_from(len).unwrap(),
            u32::try_from(len).unwrap(),
            &vec![7; len],
        ),
        PeerStep::Announce {
            at,
            compressed,
            original,
            wire,
        } => {
            let flags = DATA_START | if compressed { DATA_COMPRESSED } else { 0 };
            data(odd(&at), flags, original, wire, &[])
        }
        PeerStep::Data(at, flags, bytes) => {
            encode_mux_frame(FRAME_DATA, odd(&at), &[vec![flags], bytes].concat())
        }
        PeerStep::Credit(at, complete, amount) => {
            let payload = [&[complete][..], &amount.to_be_bytes()].concat();
            encode_mux_frame(FRAME_CREDIT, pick(&at), &payload)
        }
        PeerStep::Close(at) => encode_mux_frame(FRAME_CLOSE, odd(&at), &[]),
        PeerStep::Reset(at) => encode_mux_frame(FRAME_RESET, odd(&at), &[]),
        PeerStep::Raw(bytes) => bytes,
        PeerStep::Local(_) => panic!("handled by the caller"),
    }
}

/// What the reader task does with one frame, without hiding a panic inside a task.
fn receive(session: &MuxSession, frame: &[u8]) -> Result<(), MuxError> {
    dispatch_incoming(&session.inner, frame).inspect_err(|error| session.inner.fail(error))
}

async fn run_hostile_peer(steps: Vec<PeerStep>) -> Result<(), TestCaseError> {
    let ([_peer, carrier], [_, gates], _) = gated_pair(0, 64 * 1024);
    let session =
        MuxSession::open_local(carrier, SessionRole::Responder, SessionOptions::default());
    let mut local = Peer {
        session,
        gates,
        next_id: 2,
        endpoints: Vec::new(),
    };
    let mut opened = 0;
    let mut failure = None;
    for step in steps {
        match step {
            PeerStep::Local(op) => local.run(op).await?,
            step => {
                if let Err(error) = receive(&local.session, &hostile_frame(step, &mut opened)) {
                    failure = Some(error);
                    break;
                }
            }
        }
        local.accept().await;
        check_state(&local.session)?;
    }
    if let Some(error) = failure {
        let closed = tokio::time::timeout(Duration::from_secs(1), local.session.closed()).await;
        prop_assert_eq!(
            closed.ok(),
            Some(error.clone()),
            "closed() reports an earlier failure"
        );
        let drained = tokio::time::timeout(Duration::from_secs(1), async {
            while local.session.accept_stream().await.is_some() {}
        });
        prop_assert!(
            drained.await.is_ok(),
            "accept_stream() ends after a failure"
        );
        prop_assert_eq!(
            local
                .session
                .open_stream(&StreamOptions::new(StreamPriority::Bulk))
                .err(),
            Some(error)
        );
    } else {
        // The writer survived: it still drains everything queued for the peer.
        local.gates.write.add_permits(OPEN_GATE);
        settle().await;
        {
            let state = local.session.inner.state.lock().unwrap();
            prop_assert!(state.control.is_empty() && state.openings.is_empty());
        }
        check_state(&local.session)?;
        local.session.close("done");
    }
    check_released(&local.session)
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Sim))]

    #[test]
    fn prop_interleaved_streams_deliver_without_deadlock(
        ops in vec((0_usize..2, op()), 1..90),
        frame_size in prop_oneof![1 => 64_usize..256, 3 => Just(64 * 1024)],
    ) {
        simulate(run_schedule(ops, frame_size))?;
    }

    #[test]
    fn prop_hostile_frames_never_panic_or_leak_buffered_bytes(
        steps in vec(peer_step(), 1..60),
    ) {
        simulate(run_hostile_peer(steps))?;
    }

    #[test]
    fn prop_oversize_message_resets_only_its_stream(
        limit in 0_usize..40_000,
        streams in vec((any::<bool>(), message()), 1..12),
    ) {
        simulate(async {
            let options = SessionOptions {
                // Streams with metadata are limited.
                max_incoming_message_bytes: Some(Arc::new(move |options: &StreamOptions| {
                    if options.metadata.is_empty() { MAX_STREAM_MESSAGE } else { limit }
                })),
                ..SessionOptions::default()
            };
            let ([client, server], _, audit) = local_pair(OPEN_GATE, 64 * 1024, options);
            let mut sides = Vec::new();
            for (limited, message) in &streams {
                let options = StreamOptions::new(StreamPriority::Bulk)
                    .with_metadata(vec![1; usize::from(*limited)]);
                let mut from = Endpoint::new(client.open_stream(&options).unwrap());
                let mut to = Endpoint::new(server.accept_stream().await.unwrap());
                to.read(true);
                from.send(message, false).await?;
                sides.push((from, to));
            }
            settle().await;
            for ((limited, message), (from, to)) in streams.iter().zip(&mut sides) {
                let breached = *limited && message.len > limit;
                prop_assert_eq!(from.stream.is_cancelled(), breached);
                prop_assert_eq!(to.stream.is_cancelled(), breached);
                let received = to.inbox.lock().unwrap().messages.clone();
                let expected = if breached { Vec::new() } else { from.admitted.clone() };
                prop_assert!(received == expected);
                from.stream.close();
                to.stream.close();
            }
            settle().await;
            for session in [&client, &server] {
                check_alive(session)?;
                check_released(session)?;
            }
            prop_assert_eq!(&audit.lock().unwrap().violations, &Vec::<String>::new());
            Ok(())
        })?;
    }

    #[test]
    fn prop_stream_limit_counts_both_directions_and_recovers(
        from_initiator in 0_usize..=128,
        retired in vec((any::<Index>(), any::<bool>()), 1..20),
    ) {
        simulate(async {
            let ([initiator, responder], _, audit) =
                local_pair(OPEN_GATE, 64 * 1024, SessionOptions::default());
            let bulk = || StreamOptions::new(StreamPriority::Bulk);
            let mut pairs = Vec::new();
            for index in 0..128 {
                let (from, to) = if index < from_initiator {
                    (&initiator, &responder)
                } else {
                    (&responder, &initiator)
                };
                let opened = from.open_stream(&bulk()).unwrap();
                let accepted = to.accept_stream().await.unwrap();
                prop_assert_eq!(opened.id(), accepted.id());
                pairs.push((opened, accepted));
            }
            for session in [&initiator, &responder] {
                prop_assert_eq!(
                    session.open_stream(&bulk()).err(),
                    Some(MuxError::StreamLimitExceeded)
                );
            }
            let count = retired.len();
            for (at, reset) in retired {
                let (opened, accepted) = pairs.swap_remove(at.index(pairs.len()));
                if reset {
                    opened.reset();
                } else {
                    opened.close();
                    accepted.close();
                }
            }
            settle().await;
            for _ in 0..count {
                let opened = initiator.open_stream(&bulk()).unwrap();
                let accepted = responder.accept_stream().await.unwrap();
                pairs.push((opened, accepted));
            }
            prop_assert_eq!(
                initiator.open_stream(&bulk()).err(),
                Some(MuxError::StreamLimitExceeded)
            );
            check_alive(&initiator)?;
            // A peer that ignores the limit loses the session.
            let open = encode_mux_frame(FRAME_OPEN, u32::MAX, &[4, 0]);
            prop_assert_eq!(receive(&responder, &open), Err(MuxError::InvalidPeerStreamId));
            check_released(&responder)?;
            prop_assert_eq!(&audit.lock().unwrap().violations, &Vec::<String>::new());
            Ok(())
        })?;
    }

    #[test]
    fn prop_consuming_with_a_full_control_queue_never_strands_the_sender(
        queued in 505_u32..520,
        len in 0_usize..3_000,
    ) {
        simulate(async {
            let ([_peer, carrier], _, _) = gated_pair(0, 64 * 1024);
            let session =
                MuxSession::open_local(carrier, SessionRole::Responder, SessionOptions::default());
            let message = [&[DATA_START | DATA_END][..], &u32::try_from(len).unwrap().to_be_bytes(), &u32::try_from(len).unwrap().to_be_bytes(), &vec![7; len]].concat();
            receive(&session, &encode_mux_frame(FRAME_OPEN, 1, &[4, 0])).unwrap();
            receive(&session, &encode_mux_frame(FRAME_DATA, 1, &message)).unwrap();
            let stream = session.accept_stream().await.unwrap();
            // The carrier is stalled, so every local RESET stays queued.
            for index in 1..=queued {
                receive(&session, &encode_mux_frame(FRAME_OPEN, index * 2 + 1, &[4, 0])).unwrap();
                session.accept_stream().await.unwrap().reset();
                if session.inner.state.lock().unwrap().failure.is_some() {
                    break;
                }
            }
            match stream.recv().await {
                Ok(received) => {
                    prop_assert_eq!(received.map(|bytes| bytes.len()), Some(len));
                    let state = session.inner.state.lock().unwrap();
                    let credit = |frame: &Vec<u8>| frame[0] == FRAME_CREDIT && frame[4] == 1;
                    prop_assert!(state.control.iter().any(credit));
                }
                // Without its credit the peer could never send again, so the session must end.
                Err(error) => {
                    prop_assert_eq!(error, MuxError::ControlQueueOverflow);
                    let failure = session.inner.state.lock().unwrap().failure.clone();
                    prop_assert_eq!(failure, Some(MuxError::ControlQueueOverflow));
                    check_released(&session)?;
                }
            }
            Ok(())
        })?;
    }
}

/// Each malformed peer frame ends the session with the error that names its defect, and never
/// panics (SIGO-1173): an empty or truncated header, truncated OPEN/DATA/CREDIT payloads, and
/// DATA length fields beyond the message limit.
#[test]
fn malformed_frames_fail_with_the_error_that_names_the_defect() {
    let start = [DATA_START][..].to_vec();
    let lengths = |original: u32, wire: u32| {
        [
            &[DATA_START][..],
            &original.to_be_bytes(),
            &wire.to_be_bytes(),
        ]
        .concat()
    };
    let cases: Vec<(&str, Vec<u8>, MuxError)> = vec![
        ("empty frame", Vec::new(), MuxError::InvalidFrame),
        (
            "truncated header",
            vec![FRAME_DATA, 0, 0, 0],
            MuxError::InvalidFrame,
        ),
        (
            "empty OPEN",
            encode_mux_frame(FRAME_OPEN, 3, &[]),
            MuxError::InvalidOpen,
        ),
        (
            "truncated OPEN",
            encode_mux_frame(FRAME_OPEN, 3, &[0]),
            MuxError::InvalidOpen,
        ),
        (
            "empty DATA",
            encode_mux_frame(FRAME_DATA, 1, &[]),
            MuxError::InvalidData,
        ),
        (
            "START without lengths",
            encode_mux_frame(FRAME_DATA, 1, &start),
            MuxError::InvalidData,
        ),
        (
            "START with truncated lengths",
            encode_mux_frame(
                FRAME_DATA,
                1,
                &[&start[..], &[0, 0, 0, 4, 0, 0, 0]].concat(),
            ),
            MuxError::InvalidData,
        ),
        (
            "oversized original length",
            encode_mux_frame(FRAME_DATA, 1, &lengths(u32::MAX, u32::MAX)),
            MuxError::InvalidMessageLengths,
        ),
        (
            "chunk past the announced length",
            encode_mux_frame(FRAME_DATA, 1, &[&lengths(1, 1)[..], &[7, 7]].concat()),
            MuxError::MessageLengthMismatch,
        ),
        (
            "empty CREDIT",
            encode_mux_frame(FRAME_CREDIT, 1, &[]),
            MuxError::InvalidCredit,
        ),
        (
            "truncated CREDIT",
            encode_mux_frame(FRAME_CREDIT, 1, &[0, 0, 0, 1]),
            MuxError::InvalidCredit,
        ),
        (
            "oversized CREDIT",
            encode_mux_frame(FRAME_CREDIT, 1, &[0, 0, 0, 0, 1, 0]),
            MuxError::InvalidCredit,
        ),
    ];
    for (name, frame, expected) in cases {
        let error = simulate(async {
            let ([_peer, carrier], _, _) = gated_pair(0, 64 * 1024);
            let session =
                MuxSession::open_local(carrier, SessionRole::Responder, SessionOptions::default());
            receive(&session, &encode_mux_frame(FRAME_OPEN, 1, &[4, 0])).unwrap();
            receive(&session, &frame).unwrap_err()
        });
        assert_eq!(error, expected, "{name}");
    }
}
