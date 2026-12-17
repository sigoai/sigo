#![cfg(unix)]

use std::fs::File;
use std::io::{ErrorKind, Read, Write};
use std::os::fd::{AsFd, AsRawFd, BorrowedFd};
use std::os::unix::net::UnixStream;

use sigo_platform::fd::adopt_inherited_fd;
use sigo_platform::handoff::{MAX_DESCRIPTORS, receive_descriptors, send_descriptors};

#[test]
fn received_descriptors_work_after_the_sender_closes_its_own() {
    let (sender, receiver) = UnixStream::pair().unwrap();
    let (mut first, first_sent) = UnixStream::pair().unwrap();
    let (mut second, second_sent) = UnixStream::pair().unwrap();
    send_descriptors(&sender, &[first_sent.as_fd(), second_sent.as_fd()]).unwrap();
    drop((first_sent, second_sent));

    let received = receive_descriptors(&receiver, 4).unwrap();
    assert_eq!(received.len(), 2);
    for descriptor in &received {
        // Close-on-exec is set, so the descriptor does not look inherited.
        let number = descriptor.as_raw_fd().unsigned_abs();
        let error = adopt_inherited_fd(number).unwrap_err();
        assert_eq!(error.kind(), ErrorKind::InvalidInput);
    }
    for (descriptor, text) in received.into_iter().zip([b"first!", b"second"]) {
        UnixStream::from(descriptor).write_all(text).unwrap();
    }
    let mut texts = (String::new(), String::new());
    first.read_to_string(&mut texts.0).unwrap();
    second.read_to_string(&mut texts.1).unwrap();
    assert_eq!(texts, ("first!".to_owned(), "second".to_owned()));
}

#[test]
fn messages_without_descriptors_and_closed_sockets_yield_nothing() {
    let (mut sender, receiver) = UnixStream::pair().unwrap();
    send_descriptors(&sender, &[]).unwrap();
    sender.write_all(b"x").unwrap();
    assert!(receive_descriptors(&receiver, 4).unwrap().is_empty());
    drop(sender);
    assert!(receive_descriptors(&receiver, 4).unwrap().is_empty());
}

#[test]
fn a_full_message_arrives_and_a_larger_one_is_rejected() {
    let (sender, receiver) = UnixStream::pair().unwrap();
    let file = File::open("/dev/null").unwrap();
    let descriptors: Vec<BorrowedFd<'_>> = vec![file.as_fd(); MAX_DESCRIPTORS + 1];
    let error = send_descriptors(&sender, &descriptors).unwrap_err();
    assert_eq!(error.kind(), ErrorKind::InvalidInput);

    send_descriptors(&sender, &descriptors[..MAX_DESCRIPTORS]).unwrap();
    let received = receive_descriptors(&receiver, MAX_DESCRIPTORS).unwrap();
    assert_eq!(received.len(), MAX_DESCRIPTORS);
}
