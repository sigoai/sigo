#![cfg(unix)]

use std::net::{Ipv4Addr, UdpSocket};

use sigo_platform::net::{
    FakeNetworkMonitor, InterfaceAddress, NetworkMonitor, SystemNetworkMonitor,
};

#[test]
fn system_snapshot_is_sorted_distinct_and_without_loopback() {
    let addresses = SystemNetworkMonitor.active_addresses().unwrap();
    assert!(addresses.is_sorted_by(|a, b| a < b), "{addresses:?}");
    for entry in &addresses {
        assert!(!entry.interface.is_empty());
        assert!(!entry.address.is_loopback(), "{entry:?}");
    }
}

#[test]
fn system_snapshot_contains_the_address_of_the_default_route() {
    // Connecting a UDP socket selects a source address without sending a packet.
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).unwrap();
    if socket.connect((Ipv4Addr::new(192, 0, 2, 1), 9)).is_err() {
        return; // This machine has no IPv4 route.
    }
    let source = socket.local_addr().unwrap().ip();
    if source.is_loopback() {
        return;
    }
    let addresses = SystemNetworkMonitor.active_addresses().unwrap();
    assert!(
        addresses.iter().any(|entry| entry.address == source),
        "{source} is missing from {addresses:?}"
    );
}

#[test]
fn fake_snapshot_follows_the_test() {
    let monitor = FakeNetworkMonitor::default();
    assert_eq!(monitor.active_addresses().unwrap(), []);
    let wifi = InterfaceAddress {
        interface: "en0".to_owned(),
        address: Ipv4Addr::new(192, 0, 2, 7).into(),
    };
    monitor.set(vec![wifi.clone(), wifi.clone()]);
    assert_eq!(monitor.active_addresses().unwrap(), [wifi]);
}
