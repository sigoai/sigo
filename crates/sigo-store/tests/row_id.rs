use sigo_store::{row_id, row_optional_id};
use sigo_types::id::{BotId, IdError};

#[test]
fn text_ids_validate_at_the_row_boundary_and_preserve_null() {
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.query_row("SELECT 'bot_1', NULL, ''", [], |row| {
        assert_eq!(row_id::<BotId>(row, 0)?.as_str(), "bot_1");
        assert_eq!(row_optional_id::<BotId>(row, 1)?, None);
        let error = row_optional_id::<BotId>(row, 2).unwrap_err();
        assert!(matches!(
            error,
            rusqlite::Error::FromSqlConversionFailure(2, _, source)
                if source.downcast_ref::<IdError>().is_some()
        ));
        Ok(())
    })
    .unwrap();
}
