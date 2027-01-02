use super::super::side_tests::Bench;
use super::*;

/// Puts one message into the store as it is kept there, in a turn of its own unless `turn` is none.
async fn put(
    bench: &Bench,
    conversation: &str,
    seq: u32,
    kind: &str,
    text: &str,
    turn: Option<bool>,
) {
    let (conversation, kind) = (conversation.to_owned(), kind.to_owned());
    let payload = if kind == "user_message" {
        serde_json::json!({"kind": kind, "text": text, "source": {"kind": "trusted_device"}})
    } else {
        serde_json::json!({"kind": kind, "parts": [{"id": "reply", "kind": "text", "text": text}]})
    };
    let write = move |conn: &mut Connection| {
        let id = format!("{conversation}_{seq}");
        let bot: String = conn.query_row(
            "SELECT bot_id FROM bot_conversations WHERE id = ?1",
            [&conversation],
            |row| row.get(0),
        )?;
        if let Some(tainted) = turn {
            conn.execute(
                "INSERT INTO bot_turns (id, bot_id, conversation_id, operation_id, kind, status,
                    tainted, started_at, updated_at)
                 VALUES ('t_' || ?1, ?2, ?3, 'op_' || ?1, 'user', 'done', ?4, 1, 1)",
                params![id, bot, conversation, tainted],
            )?;
        }
        conn.execute(
            "INSERT INTO bot_conversation_items
                (bot_id, conversation_id, seq, id, kind, turn_id, payload_json, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 't_' || ?4, ?6, ?3)",
            params![bot, conversation, seq, id, kind, payload.to_string()],
        )?;
        Ok(())
    };
    bench.store.sqlite().write_async(write).await.unwrap();
}

async fn run(bench: &Bench, sql: &'static str) {
    let run = move |conn: &mut Connection| Ok(conn.execute_batch(sql)?);
    bench.store.sqlite().write_async(run).await.unwrap();
}

async fn search(bench: &Bench, query: &str) -> SearchResult {
    let words = SearchWords::parse(query).unwrap();
    let asking = "turn_asking".parse().unwrap();
    let search = bench.store.search(&bench.bot, &asking, &words, 8);
    search.await.unwrap()
}

async fn places(bench: &Bench, query: &str) -> Vec<u32> {
    let result = search(bench, query).await;
    let seqs = result.found.iter().map(|found| found.place.seq.unwrap());
    seqs.collect()
}

#[tokio::test]
async fn chinese_and_english_words_of_any_length_are_found_also_after_a_recap() {
    let bench = Bench::new().await;
    let main = "bot_1";
    put(
        &bench,
        main,
        10,
        "user_message",
        "灰度发布的端口改成 8443，别用猫",
        Some(false),
    )
    .await;
    put(
        &bench,
        main,
        11,
        "assistant_message",
        "The Staging Report is ready.",
        Some(false),
    )
    .await;
    put(
        &bench,
        main,
        12,
        "user_message",
        "Which ports are open?",
        Some(false),
    )
    .await;
    // A recap stands for all of them in the prompt. The messages stay, and so they are found.
    run(
        &bench,
        "INSERT INTO bot_compaction_mirror (bot_id, conversation_id, compaction_epoch, summary,
            constraints_json, compacted_through_seq, tainted, updated_at)
         VALUES ('bot_1', 'bot_1', 1, 'A recap.', '[]', 12, 0, 1)",
    )
    .await;
    for word in [
        "猫",
        "端口",
        "灰度发",
        "灰度发布的端口",
        "8443",
        "端口 8443",
        "“端口”，猫",
    ] {
        assert_eq!(places(&bench, word).await, [10], "{word}");
    }
    for word in ["staging", "STAGING report", "stag"] {
        assert_eq!(places(&bench, word).await, [11], "{word}");
    }
    // A word that begins with what was asked goes before one that only holds it.
    assert_eq!(places(&bench, "port").await, [12, 11]);
    assert_eq!(places(&bench, "狗").await, [0; 0]);

    // Text with all the words hides text with some, and some words are said to be some.
    let some = search(&bench, "staging 端口 zebra").await;
    assert!(some.partial);
    assert_eq!(some.found.len(), 2);
    assert!(!search(&bench, "staging report").await.partial);
    bench.close().await;
}

#[tokio::test]
async fn an_outside_conversation_and_another_bot_are_never_searched() {
    let bench = Bench::new().await;
    bench
        .store
        .open_outside(
            &bench.bot,
            &"group".parse().unwrap(),
            "Vendor walrus".into(),
            "Lark".into(),
            crate::OutsideAccess::Read,
            1_000,
        )
        .await
        .unwrap();
    run(
        &bench,
        "CREATE TEMP TABLE other AS SELECT * FROM bot_bots;
         UPDATE other SET id = 'bot_2';
         INSERT INTO bot_bots SELECT * FROM other;
         DROP TABLE other;",
    )
    .await;
    for conversation in ["group", "bot_2"] {
        put(
            &bench,
            conversation,
            20,
            "user_message",
            "the walrus 海象 plan",
            Some(false),
        )
        .await;
        put(
            &bench,
            conversation,
            21,
            "assistant_message",
            "walrus 海象 noted",
            Some(false),
        )
        .await;
    }
    // A row that should not be there, so that the search itself is what keeps it out.
    run(
        &bench,
        "INSERT INTO bot_tool_summaries VALUES
            ('bot_1', 'group', 'call', 't_group_20', 'fetch', 'walrus 海象 result', 1),
            ('bot_2', 'bot_2', 'call', 't_bot_2_20', 'fetch', 'walrus 海象 result', 1)",
    )
    .await;
    for word in ["walrus", "海象", "海"] {
        assert_eq!(search(&bench, word).await.found, [], "{word}");
    }
    let group = "group".parse().unwrap();
    let read = bench.store.read_part(&bench.bot, &group, None, 1_000).await;
    assert_eq!(read.unwrap(), None);

    // The same words in a conversation with the owner are found.
    put(
        &bench,
        "bot_1",
        22,
        "user_message",
        "walrus 海象",
        Some(false),
    )
    .await;
    assert_eq!(places(&bench, "海象").await, [22]);

    // No result of an Outside turn is kept in the first place.
    let save = |conn: &mut Connection| {
        let call = "call_new".parse().unwrap();
        for turn in ["t_group_20", "t_bot_1_22"] {
            save_summary_tx(
                conn,
                &turn.parse().unwrap(),
                &call,
                "fetch",
                "kept walrus",
                5,
            )?;
        }
        let kept =
            "SELECT group_concat(conversation_id) FROM bot_tool_summaries WHERE call_id = ?1";
        Ok(conn.query_row(kept, [call.as_str()], |row| row.get::<_, String>(0))?)
    };
    let kept = bench.store.sqlite().write_async(save).await.unwrap();
    assert_eq!(kept, "bot_1");
    bench.close().await;
}

#[tokio::test]
async fn what_is_based_on_text_from_outside_is_marked() {
    let bench = Bench::new().await;
    put(
        &bench,
        "bot_1",
        10,
        "assistant_message",
        "clean otter",
        Some(false),
    )
    .await;
    put(
        &bench,
        "bot_1",
        11,
        "assistant_message",
        "tainted otter",
        Some(true),
    )
    .await;
    // The Bot moved here, and its turns did not come along.
    put(
        &bench,
        "bot_1",
        12,
        "assistant_message",
        "moved otter",
        None,
    )
    .await;
    put(
        &bench,
        "bot_1",
        13,
        "user_message",
        "forwarded otter",
        Some(false),
    )
    .await;
    run(
        &bench,
        r#"UPDATE bot_conversation_items SET payload_json =
            json_set(payload_json, '$.source', json('{"kind":"untrusted","label":"Web"}')) WHERE seq = 13;
        INSERT INTO bot_tool_summaries VALUES
            ('bot_1', 'bot_1', 'call_a', 't_bot_1_10', 'fetch', 'clean result otter', 4),
            ('bot_1', 'bot_1', 'call_b', 't_bot_1_11', 'fetch', 'tainted result otter', 3)"#,
    )
    .await;
    let found = search(&bench, "otter").await.found;
    let marked: Vec<_> = found
        .iter()
        .map(|found| (found.excerpt.as_str(), found.untrusted))
        .collect();
    assert_eq!(
        marked,
        [
            ("forwarded otter", true),
            ("moved otter", true),
            ("tainted otter", true),
            ("clean otter", false),
            ("clean result otter", false),
            ("tainted result otter", true),
        ]
    );
    // The greeting names a turn that never was, and Sigo wrote it.
    assert!(!search(&bench, "hello").await.found[0].untrusted);
    bench.close().await;
}

#[tokio::test]
async fn a_long_tool_result_keeps_its_beginning_and_its_end() {
    let bench = Bench::new().await;
    put(&bench, "bot_1", 10, "user_message", "Check it", Some(false)).await;
    run(
        &bench,
        "INSERT INTO bot_conversation_items
            (bot_id, conversation_id, seq, id, kind, turn_id, payload_json, created_at)
         SELECT bot_id, conversation_id, 9, 'card', 'decision_card', turn_id, '{}', 1
         FROM bot_conversation_items WHERE id = 'bot_1_10'",
    )
    .await;
    let fence = crate::turns::taint::wrap_untrusted_content(
        &format!(
            "开头 {} middle {} 结尾",
            "a".repeat(3_000),
            "b".repeat(3_000)
        ),
        None,
    );
    let text = fence.wrapped;
    let save = move |conn: &mut Connection| {
        let turn = "t_bot_1_10".parse().unwrap();
        for (call, tool) in [
            ("call_1", "bot_read_tasks"),
            ("call_2", "bot_read_attachment"),
        ] {
            save_summary_tx(conn, &turn, &call.parse().unwrap(), tool, &text, 5)?;
        }
        let length = "SELECT length(summary) FROM bot_tool_summaries";
        Ok(conn.query_row(length, [], |row| row.get::<_, u32>(0))?)
    };
    let length = bench.store.sqlite().write_async(save).await.unwrap();
    assert!(length as usize <= SUMMARY_CHARS, "{length}");
    for word in ["开头", "结尾"] {
        let found = search(&bench, word).await.found;
        assert_eq!(found.len(), 1, "{word}");
        assert_eq!(found[0].by, Speaker::Tool("bot_read_tasks".to_owned()));
        // The message that the turn began with is the place, and no card before it.
        assert_eq!(found[0].place.seq, Some(10));
        assert!(found[0].excerpt.contains(word));
        assert!(!found[0].excerpt.contains("untrusted_content"));
        assert!(found[0].excerpt.chars().count() <= EXCERPT_CHARS + 12);
    }
    assert_eq!(search(&bench, "middle").await.found, []);
    bench.close().await;
}
