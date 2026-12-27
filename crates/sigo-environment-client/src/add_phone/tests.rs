use super::*;

struct SignedOut;

impl PairingPort for SignedOut {
    fn account(&self) -> Option<PairingAccount> {
        None
    }
    fn state_dir(&self) -> PathBuf {
        PathBuf::new()
    }
    fn session_bearer(&self) -> BoxFuture<'_, Option<SecretString>> {
        panic!("signed-out pairing cannot request credentials")
    }
    fn confirm(&self, _: AccountId, _: ServiceOrigin) -> BoxFuture<'_, bool> {
        panic!("signed-out pairing cannot request confirmation")
    }
}

#[tokio::test]
async fn last_view_close_invalidates_the_attempt_and_publishes_checking() {
    let (phone, actor) = PhonePairing::new(Arc::new(SignedOut), CancellationToken::new());
    let mut tasks = tokio::task::JoinSet::new();
    tasks.spawn(actor);
    let mut updates = phone.subscribe();
    phone.open();
    phone.open();
    updates
        .wait_for(|view| matches!(view, PhonePairingSnapshot::SignedOut))
        .await
        .unwrap();
    phone.close();
    assert!(matches!(*updates.borrow(), PhonePairingSnapshot::SignedOut));
    phone.close();
    updates
        .wait_for(|view| matches!(view, PhonePairingSnapshot::Checking))
        .await
        .unwrap();
    drop(phone);
    tasks.join_next().await.unwrap().unwrap();
}
#[test]
fn pairing_matrix_decodes_to_the_mobile_link_contract() {
    let scope = Scope {
        account_id: AccountId::from_static("account"),
        origin: ServiceOrigin::parse("https://pair.example.com").unwrap(),
        state_dir: PathBuf::new(),
        environment_id: EnvironmentId::from_static("01234567-89ab-cdef-0123-456789abcdef"),
    };
    let target = PhonePairingTarget {
        account: "A & B".into(),
        service: scope.origin.host().into(),
        computer: "\u{5c0f}\u{660e} + Mac".into(),
    };
    let login = AddDeviceLogin {
        token: SecretString::new("c".repeat(43)),
        expires_at: 300_000,
    };
    let mut ticket = IssuedAddDeviceCode {
        code: "a".repeat(43),
        fingerprint: "b".repeat(43),
        policy_enforced: true,
        expires_at_ms: 300_000,
        environment_id: scope.environment_id.clone(),
    };
    let modules = qr_modules(&scope, &target, "github", &login, &ticket).unwrap();
    let scale = 6;
    let quiet = 4;
    let size = (modules.len() + 2 * quiet) * scale;
    let mut pixels = vec![255; size * size];
    for (y, row) in modules.iter().enumerate() {
        for (x, module) in row.bytes().enumerate() {
            if module == b'1' {
                let top = (y + quiet) * scale;
                let left = (x + quiet) * scale;
                for dy in 0..scale {
                    let start = (top + dy) * size + left;
                    pixels[start..start + scale].fill(0);
                }
            }
        }
    }
    let mut decoder = quircs::Quirc::default();
    let payload = decoder
        .identify(size, size, &pixels)
        .next()
        .unwrap()
        .unwrap()
        .decode()
        .unwrap()
        .payload;
    assert_eq!(
        String::from_utf8(payload).unwrap(),
        format!(
            "sigo://add?s=https%3A%2F%2Fpair.example.com&e=01234567-89ab-cdef-0123-456789abcdef&k={}&t={}&l={}&a=A+%26+B&c=%E5%B0%8F%E6%98%8E+%2B+Mac&p=github",
            "b".repeat(43),
            "a".repeat(43),
            "c".repeat(43),
        ),
    );

    ticket.environment_id = "another-computer".parse().unwrap();
    assert!(qr_modules(&scope, &target, "github", &login, &ticket).is_none());
}

#[test]
fn label_removes_direction_controls_and_keeps_whole_characters() {
    assert_eq!(
        display_label(
            " \u{202e}Pixel\u{2066} 8
 ",
            "Phone"
        ),
        "Pixel 8"
    );
    assert_eq!(display_label("\u{202e}	", "Phone"), "Phone");
    let label = format!("{}\u{1f4f1}", "x".repeat(63));
    assert_eq!(display_label(&label, "Phone"), "x".repeat(63));
}

#[tokio::test]
async fn no_approval_without_a_live_review_even_when_views_reopen() {
    let (phone, actor) = PhonePairing::new(Arc::new(SignedOut), CancellationToken::new());
    let mut tasks = tokio::task::JoinSet::new();
    tasks.spawn(actor);
    phone.open();
    let id: DeviceId = "1".repeat(64).parse().unwrap();
    assert!(
        !phone
            .approve(id.clone(), "K7QM-2XFD".into(), i64::MAX)
            .await
    );
    phone.close();
    assert!(
        !phone
            .approve(id.clone(), "K7QM-2XFD".into(), i64::MAX)
            .await
    );
    phone.open();
    assert!(!phone.approve(id, "K7QM-2XFD".into(), i64::MAX).await);
    drop(phone);
    tasks.join_next().await.unwrap().unwrap();
}

#[test]
fn approval_requires_the_displayed_device_code_and_unexpired_deadline() {
    let id: DeviceId = "1".repeat(64).parse().unwrap();
    let view = PhonePairingSnapshot::Pending {
        target: PhonePairingTarget {
            account: "Account".into(),
            computer: "Mac".into(),
            service: "example.com".into(),
        },
        device_id: id.clone(),
        device_name: "Phone".into(),
        code: "K7QM-2XFD".into(),
        expires_at_ms: i64::MAX,
    };
    let mut review = Review {
        device_id: id,
        code: "K7QM-2XFD".into(),
        expires_at_ms: i64::MAX,
    };
    assert!(review.matches(&view));
    review.code = "K7QM-2XFC".into();
    assert!(!review.matches(&view));
    review.code = "K7QM-2XFD".into();
    review.expires_at_ms -= 1;
    assert!(!review.matches(&view));
    review.expires_at_ms = i64::MAX;
    review.device_id = "2".repeat(64).parse().unwrap();
    assert!(!review.matches(&view));
    let expired = PhonePairingSnapshot::Pending {
        target: PhonePairingTarget {
            account: "Account".into(),
            computer: "Mac".into(),
            service: "example.com".into(),
        },
        device_id: review.device_id.clone(),
        device_name: "Phone".into(),
        code: review.code.clone(),
        expires_at_ms: 0,
    };
    review.expires_at_ms = 0;
    assert!(!review.matches(&expired));
}

struct DelayedSession {
    requested: Notify,
    release: Notify,
    signed_in: std::sync::atomic::AtomicBool,
}

impl PairingPort for DelayedSession {
    fn account(&self) -> Option<PairingAccount> {
        self.signed_in
            .load(std::sync::atomic::Ordering::Relaxed)
            .then(|| PairingAccount {
                id: AccountId::from_static("account"),
                origin: ServiceOrigin::parse("https://pair.example.com").unwrap(),
                provider: "github".into(),
            })
    }

    fn state_dir(&self) -> PathBuf {
        PathBuf::new()
    }

    fn session_bearer(&self) -> BoxFuture<'_, Option<SecretString>> {
        Box::pin(async {
            self.requested.notify_one();
            self.release.notified().await;
            None
        })
    }

    fn confirm(&self, _: AccountId, _: ServiceOrigin) -> BoxFuture<'_, bool> {
        panic!("stale pairing cannot request confirmation")
    }
}

#[tokio::test]
async fn close_and_reopen_discard_the_previous_sessions_result() {
    let port = Arc::new(DelayedSession {
        requested: Notify::new(),
        release: Notify::new(),
        signed_in: std::sync::atomic::AtomicBool::new(true),
    });
    let (phone, actor) = PhonePairing::new(
        Arc::<DelayedSession>::clone(&port),
        CancellationToken::new(),
    );
    let mut tasks = tokio::task::JoinSet::new();
    tasks.spawn(actor);
    let mut updates = phone.subscribe();
    phone.open();
    port.requested.notified().await;
    phone.close();
    port.signed_in
        .store(false, std::sync::atomic::Ordering::Relaxed);
    phone.open();
    port.release.notify_one();
    updates
        .wait_for(|view| matches!(view, PhonePairingSnapshot::SignedOut))
        .await
        .unwrap();
    drop(phone);
    tasks.join_next().await.unwrap().unwrap();
}
