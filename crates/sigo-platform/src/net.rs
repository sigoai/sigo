//! Addresses of the machine's network interfaces.

use std::ffi::CStr;
use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::ptr;

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct InterfaceAddress {
    pub interface: String,
    pub address: IpAddr,
}

/// Source of interface snapshots; two unequal snapshots mean that the network changed.
pub trait NetworkMonitor: Send + Sync {
    /// Sorted, distinct addresses of the running interfaces, without loopback.
    fn active_addresses(&self) -> io::Result<Vec<InterfaceAddress>>;
}

/// Reads the interfaces with `getifaddrs`.
#[derive(Debug, Clone, Copy, Default)]
pub struct SystemNetworkMonitor;

impl NetworkMonitor for SystemNetworkMonitor {
    fn active_addresses(&self) -> io::Result<Vec<InterfaceAddress>> {
        let list = InterfaceList::read()?;
        let mut addresses: Vec<_> = list.iter().filter_map(active_address).collect();
        addresses.sort();
        addresses.dedup();
        Ok(addresses)
    }
}

/// Owned result of `getifaddrs`.
struct InterfaceList(*mut libc::ifaddrs);

impl InterfaceList {
    fn read() -> io::Result<Self> {
        let mut head = ptr::null_mut();
        // SAFETY: `head` is writable; on success it receives a list that `Drop` frees.
        if unsafe { libc::getifaddrs(&raw mut head) } != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(head))
    }

    fn iter(&self) -> impl Iterator<Item = &libc::ifaddrs> {
        // SAFETY: the head is null or a valid node that lives as long as `self`.
        let first = unsafe { self.0.as_ref() };
        // SAFETY: each `ifa_next` is null or a valid node of the same list.
        std::iter::successors(first, |entry| unsafe { entry.ifa_next.as_ref() })
    }
}

impl Drop for InterfaceList {
    fn drop(&mut self) {
        // SAFETY: the list came from `getifaddrs` and is freed once.
        unsafe { libc::freeifaddrs(self.0) };
    }
}

fn active_address(entry: &libc::ifaddrs) -> Option<InterfaceAddress> {
    let flags = entry.ifa_flags.cast_signed();
    let running = libc::IFF_UP | libc::IFF_RUNNING;
    if flags & running != running || flags & libc::IFF_LOOPBACK != 0 || entry.ifa_name.is_null() {
        return None;
    }
    // SAFETY: `ifa_addr` is null or points to an initialized socket address of the list.
    let family = i32::from(unsafe { entry.ifa_addr.as_ref() }?.sa_family);
    let address: IpAddr = match family {
        libc::AF_INET => {
            // SAFETY: the family guarantees the `sockaddr_in` layout.
            let socket = unsafe { &*entry.ifa_addr.cast::<libc::sockaddr_in>() };
            Ipv4Addr::from(socket.sin_addr.s_addr.to_ne_bytes()).into()
        }
        libc::AF_INET6 => {
            // SAFETY: the family guarantees the `sockaddr_in6` layout.
            let socket = unsafe { &*entry.ifa_addr.cast::<libc::sockaddr_in6>() };
            Ipv6Addr::from(socket.sin6_addr.s6_addr).into()
        }
        _ => return None,
    };
    // SAFETY: `ifa_name` is a non-null NUL-terminated string of the list.
    let interface = unsafe { CStr::from_ptr(entry.ifa_name) };
    Some(InterfaceAddress {
        interface: interface.to_string_lossy().into_owned(),
        address,
    })
}

/// Network whose addresses a test sets.
#[cfg(feature = "test-support")]
#[derive(Debug, Default)]
pub struct FakeNetworkMonitor(std::sync::Mutex<Vec<InterfaceAddress>>);

#[cfg(feature = "test-support")]
impl FakeNetworkMonitor {
    pub fn set(&self, mut addresses: Vec<InterfaceAddress>) {
        use sigo_types::sync::MutexExt;
        addresses.sort();
        addresses.dedup();
        *self.0.lock_unpoisoned() = addresses;
    }
}

#[cfg(feature = "test-support")]
impl NetworkMonitor for FakeNetworkMonitor {
    fn active_addresses(&self) -> io::Result<Vec<InterfaceAddress>> {
        use sigo_types::sync::MutexExt;
        Ok(self.0.lock_unpoisoned().clone())
    }
}
